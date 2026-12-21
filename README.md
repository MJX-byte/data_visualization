# 上海市 POI 数据可视化（D3.js 版）

把 上海市 POI 从高德原始 JSON 一路处理成前端可直接渲染的数据包，再用 D3.js + 本地行政区底图做成**可逐层下钻**的交互页面。整个流程由 `scripts/pipeline.sh` 统一控制，一条命令即可从原始数据跑到可浏览的界面。

---

## 一、快速开始

两个版本共用清洗后的数据，前端目录和服务端口独立。分别在两个终端中运行。

| 版本 | 启动命令 | 访问地址 | 前端目录 |
| --- | --- | --- | --- |
| 原版空间观察 | `./run.sh serve` | http://127.0.0.1:8766/frontend/ | `frontend/` |
| 新版城市图谱 | `./run-atlas.sh` | http://127.0.0.1:8767/frontend/ | `atlas/frontend/` |

以下为原版服务和共用数据的操作说明。

```bash
cd data_visualization_work3
./run.sh start   # 一键处理并启动，Ctrl+C 停止

# 或分步执行

./scripts/pipeline.sh all      # 清洗 → 聚合 → 自检，约 1 秒
./scripts/pipeline.sh serve    # 打开 http://127.0.0.1:8766/frontend/
```

常用命令：

| 命令 | 作用 |
| --- | --- |
| `clean` | 原始 CSV → 清洗 → `data/processed/poi_clean.csv` |
| `build` | 干净 CSV → 聚合 → `data/processed/viz_data.json`（前端数据包） |
| `verify` | 一致性自检：计数守恒、区县匹配、包围盒、下标、聚集簇 |
| `all` | clean + build + verify，幂等可重复 |
| `serve` / `serve --bg` / `stop` | 前台/后台起本地静态服务、停止 |
| `status` | 产物清单、数据规模、服务状态 |
| `clean-out` | 删除 `data/processed` 与 `logs`，回到"只有原始数据"的状态 |

环境变量：`PYTHON`（默认 `python3`）、`PORT`（默认 `8766`）。

> **为什么是本地服务而不是双击打开 HTML**：页面用 `d3.json()` 读 `../data/processed/*.json`，`file://` 协议下会被浏览器的同源策略拦掉。`serve` 起的是 `python3 -m http.server`，静态文件直出，不需要任何构建工具。

---

## 二、零第三方依赖

`requirements.txt` 是空的——这不是偷懒，而是刻意约束：**整条管线只用 Python 标准库**（`csv / json / math / statistics / pathlib`），D3 也用本地 `assets/vendor/d3.v7.min.js`，页面不请求任何 CDN。换台机器只要有 Python 3.8+ 就能跑，不需要 `pip install`，也不会有"版本对不上导致结果漂移"的问题。

代价是：聚类算法得自己写（见第五节），区界多边形面积也得自己算——这两件事都做了解释和校验。

---

## 三、项目结构

- `frontend/index.html` 是原版入口。`atlas/frontend/index.html`、`atlas.css`、`atlas.js` 是新版界面入口、样式和交互。仅加载本地 D3 v7、区界和处理后的点位。旧界面源码备份在 `legacy/previous-ui/`。
- `src/clean_poi.py`、`build_dataset.py`、`verify_dataset.py` 分别负责清洗、构建和验证。输出位于 `data/processed/`。
- `run.sh` 调用 `scripts/pipeline.sh` 控制流程。

## 四、数据口径与清洗规则

清洗逻辑写在 `src/clean_poi.py`，每一步都会计数并写进 `cleaning_report.json`。

输入为同级目录的 `../amap_poi_project/data/poi_backup.json`，重新构建时请保留该路径。历史 CSV 和 docs/screenshots 为旧版本留档。

- 解析 longitude、latitude，检查 GCJ-02 和上海范围。优先按区界确定行政区，同步更新行政代码，区界未命中时保留有效原区名。
- 按 ID 以及同名同坐标（六位小数）去重。多标签取第一组，按分号拆成三级。汽车销售、汽车维修合并至汽车服务。原始数据没有街道字段。
- 本次输入 21,350 条，删除重复 ID 266 条，修正行政区 27 条，保留 21,084 条。覆盖 16 区、16 个一级类别和 116 个子类。

## 五、空间统计

首页和下钻地图使用 D3 核密度估计生成热力图，颜色相对于当前视野，缩放后重新计算。热门商圈按行政区和高德 business_area 分组，点位取最靠近该组平均位置的设施。仅 16,392 条记录带有商圈信息，热力图仍包含全部有效样本。热门程度按设施样本数衡量，无法反映人流量。

以下为保留的离线分析结果，页面不再展示。格网为 0.005°，约 477 × 555 米，共 5,432 个非空格。聚集分析另用 0.003° 格网，按点数从高到低处理至少含 5 个点的格子。将格心合并到 900 米内最近的簇并更新加权中心，否则新建簇。共得到 323 个簇，按成员最多的区归属。阈值会影响结果，样本按区和类别采集，不能外推实际设施总量。

## 六、新版交互

- 地图使用本地行政区界，支持缩放、拖动和复位。热力图显示当前视野的相对密度，商圈标记按设施数量优先显示，缩放可查看更多。点位层可悬停查看名称与地址。
- 首页只展示地图和一张可切换排行。点击行政区、商圈或设施类别逐级筛选。选中类别后可在细分类别环图上选择子类，点击设施列表中的名称可定位。面包屑可以回到任意上层。
- 搜索覆盖全市。选中当前范围外的设施会恢复全市范围，再定位到该设施。
