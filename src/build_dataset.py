#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""第二步：把清洗表聚合成为前端可以直接用的数据集。

产出 data/processed/viz_data.json，包含：

- categories / subs：一级类别与二级类别的词表（前端用下标引用，减小体积）
- districts：区县 POI 数量、面积、密度、类型多样性（归一化香农熵）
- matrix：区县 × 类别 交叉计数，供热力矩阵使用
- grid：约 500 米的方形格网聚合，供地图密度层使用
- clusters：密度聚集簇（格网连通域算法），供"聚集情况"图层使用
- points：逐条点位（含类别、区县、子类下标与名称），供下钻视图实时筛选

另外输出两份便于人工核对的 CSV：district_summary.csv、cluster_summary.csv。

运行：python3 src/build_dataset.py
"""

from __future__ import annotations

import csv
import json
import math
import sys
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
IN_CSV = ROOT / "data" / "processed" / "poi_clean.csv"
OUT_DIR = ROOT / "data" / "processed"
BOUNDARY = ROOT / "assets" / "shanghai.json"

GRID_DEG = 0.005          # 约 480 m × 555 m
CLUSTER_DEG = 0.003       # 聚集判定使用的格网（约 290 m）
CLUSTER_MIN_POINTS = 5    # 单格网至少 5 个 POI 才算"密"
CLUSTER_MAX_RADIUS_M = 900  # 聚集簇的最大合并半径，避免连成一整片
KM_PER_DEG_LAT = 110.57
KM_PER_DEG_LON = 95.40    # 31.2°N 附近

# 行政区面积（km²，公开统计口径）。区界多边形包含江面与滩涂，
# 直接量算会把浦东、崇明算大 40% 以上，密度对比用这里的统计面积更稳。
DISTRICT_AREA_KM2 = {
    "黄浦区": 20.46, "徐汇区": 54.93, "长宁区": 38.30, "静安区": 36.88,
    "普陀区": 55.53, "虹口区": 23.48, "杨浦区": 60.61, "闵行区": 372.56,
    "宝山区": 270.99, "嘉定区": 464.20, "浦东新区": 1210.41, "金山区": 586.05,
    "松江区": 605.64, "青浦区": 670.14, "奉贤区": 687.39, "崇明区": 1413.00,
}


# --------------------------------------------------------------------------- #
# 几何辅助：区县面积（等距近似）与包围盒
# --------------------------------------------------------------------------- #
def ring_area_km2(ring: list) -> float:
    """鞋带公式求环面积；经度按 31.2°N 缩放成公里。"""
    area = 0.0
    count = len(ring)
    for i in range(count):
        x1, y1 = ring[i][0] * KM_PER_DEG_LON, ring[i][1] * KM_PER_DEG_LAT
        x2, y2 = ring[(i + 1) % count][0] * KM_PER_DEG_LON, ring[(i + 1) % count][1] * KM_PER_DEG_LAT
        area += x1 * y2 - x2 * y1
    return abs(area) / 2


def geometry_area_km2(geometry: dict) -> float:
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    total = 0.0
    for polygon in polygons:
        total += ring_area_km2(polygon[0])
        for hole in polygon[1:]:
            total -= ring_area_km2(hole)
    return round(total, 2)


def ring_bbox(ring: list) -> list:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return [min(xs), min(ys), max(xs), max(ys)]


def geometry_bbox(geometry: dict) -> list:
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    boxes = [ring_bbox(polygon[0]) for polygon in polygons]
    return [min(b[0] for b in boxes), min(b[1] for b in boxes),
            max(b[2] for b in boxes), max(b[3] for b in boxes)]


def geometry_centroid(geometry: dict) -> list:
    """面积加权质心，够用且不依赖形状库。"""
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    best, best_area = None, -1.0
    for polygon in polygons:
        area = ring_area_km2(polygon[0])
        if area > best_area:
            best, best_area = polygon[0], area
    sx = sy = n = 0
    for point in best:
        sx += point[0]
        sy += point[1]
        n += 1
    return [round(sx / n, 6), round(sy / n, 6)]


def signed_ring_area(ring: list) -> float:
    """平面鞋带公式，用来判断环是顺时针还是逆时针。"""
    area = 0.0
    count = len(ring)
    for i in range(count):
        x1, y1 = ring[i][0], ring[i][1]
        x2, y2 = ring[(i + 1) % count][0], ring[(i + 1) % count][1]
        area += x1 * y2 - x2 * y1
    return area / 2


def fix_winding(geojson: dict) -> int:
    """D3 按球面多边形解释 GeoJSON：外环必须顺时针。

    原始区界来自高德，环方向是逆时针，D3 会把它理解成"整个地球减去这个区"，
    导致 geoBounds 返回全球范围、fitExtent 直接算出 NaN。这里统一反转成顺时针，
    内环（洞）方向也会随之反转，保持与外环相反。
    """
    flipped = 0
    for feature in geojson["features"]:
        geometry = feature["geometry"]
        polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
        for polygon in polygons:
            for index, ring in enumerate(polygon):
                is_outer = index == 0
                # 外环转为顺时针（有向面积为负），内环保持相反方向
                if (is_outer and signed_ring_area(ring) > 0) or (not is_outer and signed_ring_area(ring) < 0):
                    ring.reverse()
                    flipped += 1
    return flipped


# --------------------------------------------------------------------------- #
# 读清洗表
# --------------------------------------------------------------------------- #
def load_clean_rows() -> list[dict]:
    if not IN_CSV.exists():
        raise SystemExit(f"缺少 {IN_CSV}，请先运行 src/clean_poi.py")
    with IN_CSV.open(encoding="utf-8-sig", newline="") as fh:
        rows = []
        for row in csv.DictReader(fh):
            row["lon"] = float(row["lon"])
            row["lat"] = float(row["lat"])
            rows.append(row)
    if not rows:
        raise SystemExit("poi_clean.csv 为空")
    return rows


# --------------------------------------------------------------------------- #
# 聚合
# --------------------------------------------------------------------------- #
def build_grid(rows: list[dict], district_index: dict, category_index: dict) -> list[list]:
    cells = defaultdict(lambda: [0, Counter()])
    for row in rows:
        key = (math.floor(row["lon"] / GRID_DEG), math.floor(row["lat"] / GRID_DEG))
        cells[key][0] += 1
        cells[key][1][row["category_l1"]] += 1
    grid = []
    for (gx, gy), (count, cats) in sorted(cells.items()):
        lon = round((gx + 0.5) * GRID_DEG, 6)
        lat = round((gy + 0.5) * GRID_DEG, 6)
        dominant = cats.most_common(1)[0][0]
        grid.append([lon, lat, count, category_index[dominant]])
    return grid


def build_clusters(rows: list[dict], district_index: dict, category_index: dict) -> list[dict]:
    """密度聚集簇：高密度格网 + 有半径上限的贪心聚合。

    先按 0.003° 落格，丢掉稀疏格子；再按格子内的点数从多到少，
    把格子并入 900 m 内最近的簇（不超过上限就新建）。相比连通域，
    这里不会把市中心连成一个覆盖整区的巨簇，结果更接近"商圈"尺度。
    """
    buckets = defaultdict(list)
    for row in rows:
        buckets[(math.floor(row["lon"] / CLUSTER_DEG), math.floor(row["lat"] / CLUSTER_DEG))].append(row)

    cells = [(key, items) for key, items in buckets.items() if len(items) >= CLUSTER_MIN_POINTS]
    cells.sort(key=lambda kv: -len(kv[1]))

    def cell_center(key):
        cx, cy = key
        return ((cx + 0.5) * CLUSTER_DEG, (cy + 0.5) * CLUSTER_DEG)

    clusters = []  # [{lon, lat, total, cells:[key]}]
    for key, items in cells:
        lon, lat = cell_center(key)
        best, best_dist = None, CLUSTER_MAX_RADIUS_M
        for cluster in clusters:
            dist = math.hypot((lon - cluster["lon"]) * KM_PER_DEG_LON,
                              (lat - cluster["lat"]) * KM_PER_DEG_LAT) * 1000
            if dist < best_dist:
                best, best_dist = cluster, dist
        weight = len(items)
        if best is None:
            clusters.append({"lon": lon, "lat": lat, "total": weight, "cells": [key]})
        else:
            total = best["total"] + weight
            best["lon"] += (lon - best["lon"]) * weight / total
            best["lat"] += (lat - best["lat"]) * weight / total
            best["total"] = total
            best["cells"].append(key)

    result = []
    for cluster in clusters:
        members = [row for key in cluster["cells"] for row in buckets[key]]
        lon = sum(r["lon"] for r in members) / len(members)
        lat = sum(r["lat"] for r in members) / len(members)
        cats = Counter(r["category_l1"] for r in members)
        district = Counter(r["district"] for r in members).most_common(1)[0][0]
        spread = math.sqrt(
            sum(((r["lon"] - lon) * KM_PER_DEG_LON) ** 2 + ((r["lat"] - lat) * KM_PER_DEG_LAT) ** 2
                for r in members) / len(members)
        )
        result.append({
            "lon": round(lon, 6),
            "lat": round(lat, 6),
            "count": len(members),
            "category": cats.most_common(1)[0][0],
            "ci": category_index[cats.most_common(1)[0][0]],
            "district": district,
            "radius_m": int(round(spread * 1000)) or 150,
            "mix": [{"name": name, "count": n} for name, n in cats.most_common(4)],
        })

    result.sort(key=lambda c: -c["count"])
    return result


def shannon_diversity(counter: Counter, k: int) -> float:
    total = sum(counter.values())
    if total <= 1 or k <= 1:
        return 0.0
    entropy = -sum((n / total) * math.log(n / total) for n in counter.values() if n)
    return round(entropy / math.log(k), 4)


def main() -> int:
    rows = load_clean_rows()
    geojson = json.loads(BOUNDARY.read_text(encoding="utf-8"))
    flipped = fix_winding(geojson)
    district_features = {f["properties"]["name"]: f for f in geojson["features"]}

    category_counter = Counter(r["category_l1"] for r in rows)
    categories = [{"name": name, "count": n} for name, n in category_counter.most_common()]
    category_index = {c["name"]: i for i, c in enumerate(categories)}

    sub_counter = Counter((r["category_l1"], r["category_l2"]) for r in rows)
    subs = [
        {"name": name, "ci": category_index[cat], "count": n}
        for (cat, name), n in sorted(sub_counter.items(), key=lambda kv: (-kv[1], kv[0]))
    ]
    sub_index = {(s["ci"], s["name"]): i for i, s in enumerate(subs)}

    # 区县统计（只保留区界里真实存在的 16 个区，顺序按面积从大到小）
    district_rows = defaultdict(list)
    for row in rows:
        district_rows[row["district"]].append(row)

    districts = []
    for name, items in district_rows.items():
        feature = district_features.get(name)
        if feature is None:
            continue
        cat_counter = Counter(r["category_l1"] for r in items)
        area = DISTRICT_AREA_KM2.get(name) or geometry_area_km2(feature["geometry"])
        districts.append({
            "name": name,
            "adcode": str(feature["properties"].get("adcode", "")),
            "count": len(items),
            "areaKm2": area,
            "shapeAreaKm2": geometry_area_km2(feature["geometry"]),
            "density": round(len(items) / area, 1),
            "diversity": shannon_diversity(cat_counter, len(categories)),
            "topCategory": cat_counter.most_common(1)[0][0],
            "bbox": [round(v, 5) for v in geometry_bbox(feature["geometry"])],
            "centroid": geometry_centroid(feature["geometry"]),
        })
    districts.sort(key=lambda d: -d["areaKm2"])

    matrix = []
    for district in districts:
        counter = Counter(r["category_l1"] for r in district_rows[district["name"]])
        matrix.append([counter.get(c["name"], 0) for c in categories])

    grid = build_grid(rows, None, category_index)
    clusters = build_clusters(rows, None, category_index)

    points = []
    for row in rows:
        points.append([
            round(row["lon"], 5),
            round(row["lat"], 5),
            category_index[row["category_l1"]],
            next(i for i, d in enumerate(districts) if d["name"] == row["district"]),
            sub_index[(category_index[row["category_l1"]], row["category_l2"])],
            row["name"],
            row["address"], row["business_area"],
        ])

    cleaning_report_path = OUT_DIR / "cleaning_report.json"
    cleaning = json.loads(cleaning_report_path.read_text(encoding="utf-8")) if cleaning_report_path.exists() else {}

    lons = [p[0] for p in points]
    lats = [p[1] for p in points]
    payload = {
        "meta": {
            "generatedAt": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "source": cleaning.get("source_file", IN_CSV.name),
            "records": len(points),
            "inputRows": cleaning.get("input_rows", len(points)),
            "dropped": cleaning.get("dropped", {}),
            "crs": "GCJ-02",
            "gridDeg": GRID_DEG,
            "gridMeters": round(GRID_DEG * KM_PER_DEG_LON * 1000),
            "clusterRule": f"{CLUSTER_DEG}° 格网 / 每格≥{CLUSTER_MIN_POINTS} 点 / 最近簇中心距离小于 {CLUSTER_MAX_RADIUS_M} m",
            "bbox": [min(lons), min(lats), max(lons), max(lats)],
            "phoneCoverage": cleaning.get("fields", {}).get("phone_coverage"),
        },
        "categories": categories,
        "subs": subs,
        "districts": districts,
        "matrix": matrix,
        "grid": grid,
        "clusters": clusters,
        "points": points,
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_json = OUT_DIR / "viz_data.json"
    out_json.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (OUT_DIR / "shanghai_bounds.json").write_text(
        json.dumps(geojson, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

    with (OUT_DIR / "district_summary.csv").open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["区县", "POI数", "面积km2", "密度(个/km2)", "类型多样性", "首位类型"])
        for d in districts:
            writer.writerow([d["name"], d["count"], d["areaKm2"], d["density"], d["diversity"], d["topCategory"]])

    with (OUT_DIR / "cluster_summary.csv").open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["排名", "经度", "纬度", "POI数", "所属区县", "首位类型", "半径m", "类型构成"])
        for i, c in enumerate(clusters, start=1):
            mix = " / ".join(f"{m['name']}{m['count']}" for m in c["mix"])
            writer.writerow([i, c["lon"], c["lat"], c["count"], c["district"], c["category"], c["radius_m"], mix])

    size_mb = out_json.stat().st_size / 1024 / 1024
    print(f"[build] 区界环方向修正 {flipped} 个环（D3 球面外环需顺时针）")
    print(f"[build] {len(points):,} 点 / {len(categories)} 类 / {len(districts)} 区 / "
          f"{len(grid):,} 格网 / {len(clusters)} 聚集簇")
    print(f"[build] 输出 {out_json.relative_to(ROOT)}（{size_mb:.2f} MB）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
