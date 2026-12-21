#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""第一步：把原始高德 POI 表清洗成可用于可视化的标准表。

只依赖 Python 标准库，避免安装第三方包。做的事情按顺序是：

1. 读入原始 JSON，拆分首组三级分类；
2. 坐标解析与范围校验，只保留上海范围内、坐标系为 GCJ-02 的记录；
3. 行政区标准化：adcode → 区名、旧区名归并（南汇/卢湾/闸北/崇明县）；
4. 点面归属校验：用区界多边形做射线法判断点位落在哪个区，
   与原始 district 字段不一致时以空间位置为准并计入报告；
5. 类别归一：汽车销售 / 汽车维修 合并进汽车服务，空值补"未分类"；
6. 去重：poi_id 完全相同、或同名且坐标一致视为重复；
7. 输出 data/processed/poi_clean.csv 与 cleaning_report.json。

运行：python3 src/clean_poi.py
"""

from __future__ import annotations

import csv
import json
import math
import re
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
OUT_DIR = ROOT / "data" / "processed"
BOUNDARY = ROOT / "assets" / "shanghai.json"

# 上海市陆域大致范围，用来剔除明显跑偏的坐标（含少量边界余量）
BOUNDS = (120.80, 122.30, 30.60, 31.95)

ADCODE_TO_DISTRICT = {
    "310101": "黄浦区", "310104": "徐汇区", "310105": "长宁区", "310106": "静安区",
    "310107": "普陀区", "310109": "虹口区", "310110": "杨浦区", "310112": "闵行区",
    "310113": "宝山区", "310114": "嘉定区", "310115": "浦东新区", "310116": "金山区",
    "310117": "松江区", "310118": "青浦区", "310120": "奉贤区", "310151": "崇明区",
}

DISTRICT_ALIAS = {
    "南汇区": "浦东新区", "南汇": "浦东新区",
    "卢湾区": "黄浦区", "卢湾": "黄浦区",
    "闸北区": "静安区", "闸北": "静安区",
    "崇明县": "崇明区", "崇明": "崇明区",
}

# 高德一级类别里的汽车销售 / 汽车维修样本量极小，
# 合并到"汽车服务"后再做类型对比，避免图表出现大量只有个位数的小类。
CATEGORY_MERGE = {"汽车销售": "汽车服务", "汽车维修": "汽车服务"}

CSV_FIELDS = [
    "poi_id", "name", "category_l1", "category_l2", "category_l3",
    "district", "adcode", "township", "business_area", "lon", "lat", "address", "phone", "has_phone",
]


# --------------------------------------------------------------------------- #
# 基础读取与解析
# --------------------------------------------------------------------------- #
def read_raw() -> tuple[Path, list[dict]]:
    """从高德原始备份读取，每条 POI 取首组分类，避免多标签重复计数。"""
    source = ROOT.parent / "amap_poi_project/data/poi_backup.json"
    with source.open(encoding="utf-8-sig") as fh:
        rows = json.load(fh)
    for row in rows:
        if row.get("coordinate_system") != "GCJ-02":
            raise ValueError("原始数据坐标系必须为 GCJ-02")
        levels = clean_text(row.get("type")).split("|", 1)[0].split(";")
        for i, level in enumerate(levels[:3], 1):
            row[f"category_l{i}"] = level
    return source, rows


def clean_text(value) -> str:
    """去首尾空白、压缩内部空白、去全角空格。"""
    if value is None or value == []:
        return ""
    text = str(value).replace("\u3000", " ").replace("\xa0", " ")
    return re.sub(r"\s+", " ", text).strip()


def pick(row: dict, *keys: str) -> str:
    for key in keys:
        value = clean_text(row.get(key))
        if value:
            return value
    return ""


def parse_float(value: str):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def normalize_district(raw_name: str, adcode: str) -> str:
    name = clean_text(raw_name)
    name = DISTRICT_ALIAS.get(name, name)
    if not name and adcode in ADCODE_TO_DISTRICT:
        name = ADCODE_TO_DISTRICT[adcode]
    if name and not name.endswith(("区", "县")):
        name += "区"
    return name if name in set(ADCODE_TO_DISTRICT.values()) else ""


def normalize_phone(raw: str) -> tuple[str, bool]:
    """把电话拆成"首个号码"和是否有电话，便于统计资料完整度。"""
    text = clean_text(raw)
    if not text:
        return "", False
    first = re.split(r"[;；,，/\s]+", text)[0]
    digits = re.sub(r"[^\d]", "", first)
    if len(digits) < 7:
        return "", False
    return first, True


# --------------------------------------------------------------------------- #
# 点面归属：射线法判断点是否落在区界多边形内
# --------------------------------------------------------------------------- #
def _polygons(geometry: dict) -> list:
    """把 Polygon / MultiPolygon 统一成 [polygon][ring][point][lon,lat]。"""
    if geometry["type"] == "Polygon":
        return [geometry["coordinates"]]
    if geometry["type"] == "MultiPolygon":
        return geometry["coordinates"]
    return []


def _bbox(ring: list) -> tuple:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


def _point_in_ring(x: float, y: float, ring: list) -> bool:
    inside = False
    count = len(ring)
    j = count - 1
    for i in range(count):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y):
            if x < (xj - xi) * (y - yi) / (yj - yi) + xi:
                inside = not inside
        j = i
    return inside


class DistrictIndex:
    """带外接矩形预筛的区界索引，万级点位可在数秒内完成归属校验。"""

    def __init__(self, geojson: dict):
        self.shapes = []  # [(区名, [[(ring, bbox), ...hole], ...]), ...]
        for feature in geojson["features"]:
            name = feature["properties"]["name"]
            polygons = []
            for polygon in _polygons(feature["geometry"]):
                rings = [(ring, _bbox(ring)) for ring in polygon]
                if rings:
                    polygons.append(rings)
            self.shapes.append((name, polygons))

    def locate(self, x: float, y: float) -> str:
        for name, polygons in self.shapes:
            for rings in polygons:
                outer, box = rings[0]
                if not (box[0] <= x <= box[2] and box[1] <= y <= box[3]):
                    continue
                if not _point_in_ring(x, y, outer):
                    continue
                if any(_point_in_ring(x, y, hole) for hole, _ in rings[1:]):
                    continue
                return name
        return ""


# --------------------------------------------------------------------------- #
# 主流程
# --------------------------------------------------------------------------- #
def main() -> int:
    source, raw_rows = read_raw()
    geojson = json.loads(BOUNDARY.read_text(encoding="utf-8"))
    district_index = DistrictIndex(geojson)

    counters = Counter()
    counters["raw_rows"] = len(raw_rows)

    seen_ids = set()
    seen_spots = set()
    cleaned = []
    district_fixed = 0
    district_missing = 0
    category_merged = 0

    codes = {name: code for code, name in ADCODE_TO_DISTRICT.items()}
    for line_no, row in enumerate(raw_rows, start=2):
        # --- 坐标：优先使用 GCJ-02 地图坐标，与高德底图一致 ---
        lon = parse_float(pick(row, "longitude", "map_lon", "lon_gcj02", "lon", "lng"))
        lat = parse_float(pick(row, "latitude", "map_lat", "lat_gcj02", "lat"))
        if lon is None or lat is None:
            counters["drop_bad_coordinate"] += 1
            continue
        if not (BOUNDS[0] <= lon <= BOUNDS[1] and BOUNDS[2] <= lat <= BOUNDS[3]):
            counters["drop_out_of_bounds"] += 1
            continue

        # --- 主键与去重 ---
        poi_id = pick(row, "poi_id", "id") or f"row-{line_no}"
        if poi_id in seen_ids:
            counters["drop_duplicate_id"] += 1
            continue

        name = pick(row, "name") or "未命名设施"
        spot = (re.sub(r"\s+", "", name), round(lon, 6), round(lat, 6))
        if spot in seen_spots:
            counters["drop_duplicate_spot"] += 1
            continue


        # --- 行政区：字段值 + 点面校验 ---
        declared = normalize_district(pick(row, "district"), pick(row, "adcode"))
        spatial = district_index.locate(lon, lat)
        if spatial and declared and spatial != declared:
            district_fixed += 1
        district = spatial or declared
        if not district:
            counters["drop_unknown_district"] += 1
            continue
        if not declared:
            district_missing += 1

        seen_ids.add(poi_id)
        seen_spots.add(spot)
        # --- 类别 ---
        category = pick(row, "category_l1", "type1", "category") or "其他"
        if category in CATEGORY_MERGE:
            category = CATEGORY_MERGE[category]
            category_merged += 1
        sub_category = pick(row, "category_l2", "type2") or "未分类"
        sub_sub = pick(row, "category_l3", "type3")

        phone, has_phone = normalize_phone(pick(row, "telephone", "tel", "phone"))

        cleaned.append({
            "poi_id": poi_id,
            "name": name,
            "category_l1": category,
            "category_l2": sub_category,
            "category_l3": sub_sub,
            "district": district,
            "adcode": codes[district],
            "business_area": pick(row, "business_area"),
            "township": pick(row, "township"),
            "lon": round(lon, 6),
            "lat": round(lat, 6),
            "address": pick(row, "address"),
            "phone": phone,
            "has_phone": int(has_phone),
        })
        counters["kept"] += 1

    if not cleaned:
        raise SystemExit("清洗后没有任何记录，请检查原始表字段或坐标系。")

    # 稳定排序：区 → 类别 → 名称，方便人工抽查
    cleaned.sort(key=lambda r: (r["district"], r["category_l1"], r["category_l2"], r["name"]))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_csv = OUT_DIR / "poi_clean.csv"
    with out_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=CSV_FIELDS)
        writer.writeheader()
        writer.writerows(cleaned)

    category_counts = Counter(r["category_l1"] for r in cleaned)
    district_counts = Counter(r["district"] for r in cleaned)
    sub_counts = Counter((r["category_l1"], r["category_l2"]) for r in cleaned)
    phone_rate = sum(r["has_phone"] for r in cleaned) / len(cleaned)
    township_missing = sum(1 for r in cleaned if not r["township"])

    report = {
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "source_file": source.name,
        "input_rows": counters["raw_rows"],
        "output_rows": len(cleaned),
        "dropped": {
            "bad_coordinate": counters["drop_bad_coordinate"],
            "out_of_bounds": counters["drop_out_of_bounds"],
            "duplicate_id": counters["drop_duplicate_id"],
            "duplicate_spot": counters["drop_duplicate_spot"],
            "unknown_district": counters["drop_unknown_district"],
        },
        "district_check": {
            "corrected_by_polygon": district_fixed,
            "filled_from_polygon": district_missing,
            "rule": "以区界多边形射线法结果为准，未命中任何区时保留原始字段",
        },
        "category_rules": {
            "merged": CATEGORY_MERGE,
            "merged_rows": category_merged,
            "level1_total": len(category_counts),
        },
        "fields": {
            "category_level2_total": len({k[1] for k in sub_counts}),
            "phone_coverage": round(phone_rate, 4),
            "township_missing": township_missing,
            "coordinate_system": "GCJ-02",
        },
        "top_categories": category_counts.most_common(8),
        "top_districts": district_counts.most_common(8),
    }
    (OUT_DIR / "cleaning_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print(f"[clean] 读入 {counters['raw_rows']:,} 行 → 保留 {len(cleaned):,} 条"
          f"（区县按多边形修正 {district_fixed}，类别合并 {category_merged}）")
    print(f"[clean] 输出 {out_csv.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
