#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""第三步：数据自检。任何一项不通过就以非零退出码结束，保证流程脚本能中断。

检查内容：行数是否守恒、区县是否都在区界文件里、点位是否落在上海范围、
格网/区县矩阵/类别计数是否与总记录数一致、聚集簇是否越界。

运行：python3 src/verify_dataset.py
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data" / "processed"

failures = []


def check(condition: bool, message: str) -> None:
    print(("  [OK]   " if condition else "  [FAIL] ") + message)
    if not condition:
        failures.append(message)


def main() -> int:
    viz_path = DATA / "viz_data.json"
    csv_path = DATA / "poi_clean.csv"
    geo_path = ROOT / "assets" / "shanghai.json"

    print("[verify] 文件存在性")
    check(viz_path.exists(), "data/processed/viz_data.json")
    check(csv_path.exists(), "data/processed/poi_clean.csv")
    check((DATA / "cleaning_report.json").exists(), "data/processed/cleaning_report.json")
    if failures:
        return 1

    viz = json.loads(viz_path.read_text(encoding="utf-8"))
    geo = json.loads(geo_path.read_text(encoding="utf-8"))
    with csv_path.open(encoding="utf-8-sig", newline="") as fh:
        csv_rows = sum(1 for _ in csv.DictReader(fh))

    print("[verify] 计数守恒")
    records = viz["meta"]["records"]
    check(records == len(viz["points"]), f"点位 {len(viz['points']):,} == 元数据 {records:,}")
    check(records == csv_rows, f"清洗表 {csv_rows:,} == 数据集 {records:,}")
    check(records == sum(c["count"] for c in viz["categories"]), "类别计数合计等于总记录数")
    check(records == sum(sum(row) for row in viz["matrix"]), "区县×类别矩阵合计等于总记录数")
    check(records == sum(cell[2] for cell in viz["grid"]), "格网计数合计等于总记录数")
    check(records == sum(d["count"] for d in viz["districts"]), "区县计数合计等于总记录数")

    print("[verify] 空间一致性")
    names = {f["properties"]["name"] for f in geo["features"]}
    check(len(viz["districts"]) == 16, f"区县数量 {len(viz['districts'])} == 16")
    check(all(d["name"] in names for d in viz["districts"]), "区县名称都能在区界文件中找到")
    west, south, east, north = viz["meta"]["bbox"]
    inside = all(west - 1e-6 <= p[0] <= east + 1e-6 and south - 1e-6 <= p[1] <= north + 1e-6
                 for p in viz["points"])
    check(inside, "所有点位落在数据集包围盒内")
    check(120.8 <= west and east <= 122.3 and 30.6 <= south and north <= 31.95, "包围盒位于上海市范围")

    print("[verify] 下钻字段完整性")
    cat_n = len(viz["categories"])
    sub_n = len(viz["subs"])
    dist_n = len(viz["districts"])
    bad_cat = sum(1 for p in viz["points"] if not (0 <= p[2] < cat_n))
    bad_dist = sum(1 for p in viz["points"] if not (0 <= p[3] < dist_n))
    bad_sub = sum(1 for p in viz["points"] if not (0 <= p[4] < sub_n))
    check(bad_cat == 0, "类别下标合法")
    check(bad_dist == 0, "区县下标合法")
    check(bad_sub == 0, "子类下标合法")
    check(all(p[5] for p in viz["points"]), "每条点位都有设施名称")

    print("[verify] 聚集簇")
    clusters = viz["clusters"]
    check(len(clusters) > 0, f"存在 {len(clusters)} 个聚集簇")
    check(all(0 < c["count"] <= records for c in clusters), "聚集簇点数在合理区间")
    check(all(c["district"] in names for c in clusters), "聚集簇所属区县有效")

    if failures:
        print(f"[verify] 失败 {len(failures)} 项")
        return 1
    print(f"[verify] 全部通过：{records:,} 条记录 / {len(viz['categories'])} 类 / "
          f"{dist_n} 区 / {len(viz['grid']):,} 格网 / {len(clusters)} 簇")
    return 0


if __name__ == "__main__":
    sys.exit(main())
