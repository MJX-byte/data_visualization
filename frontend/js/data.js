/* ============================================================
   数据装载与索引
   前端只在启动时读一次 viz_data.json，之后所有下钻都在内存里筛选：
   这样切换层级不需要重新请求，交互更接近"图表套图表"的连续感。
   ============================================================ */
(function (POI) {
  'use strict';

  const store = {
    raw: null,
    meta: null,
    categories: [],
    subs: [],
    districts: [],
    matrix: [],
    grid: [],
    clusters: [],
    points: [],
    geo: null,
    features: new Map(),
    // 索引
    byDistrict: [],
    byCategory: [],
    bySub: [],
    byDistrictCategory: new Map(),
    subByCategory: [],
    // 派生
    total: 0,
    maxGrid: 1
  };

  POI.store = store;

  POI.load = function () {
    return Promise.all([
      d3.json('../data/processed/viz_data.json?v=area'),
      d3.json('../data/processed/shanghai_bounds.json')
    ]).then(([data, geo]) => {
      store.raw = data;
      store.meta = data.meta;
      store.categories = data.categories;
      store.subs = data.subs;
      store.districts = data.districts;
      store.matrix = data.matrix;
      store.grid = data.grid;
      store.clusters = data.clusters;
      store.total = data.meta.records;
      store.maxGrid = d3.max(data.grid, d => d[2]) || 1;

      // 点位对象化：后续按维度筛选都直接引用对象，避免反复解析数组下标
      store.points = data.points.map(p => ({
        lon: p[0], lat: p[1], ci: p[2], di: p[3], si: p[4], name: p[5], area: p[7], addr: p[6] || ''
      }));

      // 区界只保留有点位的 16 个区，顺序与 districts 对齐
      const allowed = new Set(store.districts.map(d => d.name));
      store.geo = {
        type: 'FeatureCollection',
        features: geo.features.filter(f => allowed.has(f.properties.name))
      };
      store.geo.features.forEach(f => store.features.set(f.properties.name, f));

      store.byDistrict = store.districts.map(() => []);
      store.byCategory = store.categories.map(() => []);
      store.bySub = store.subs.map(() => []);

      store.points.forEach(p => {
        store.byDistrict[p.di].push(p);
        store.byCategory[p.ci].push(p);
        store.bySub[p.si].push(p);
        const key = p.di + '|' + p.ci;
        if (!store.byDistrictCategory.has(key)) store.byDistrictCategory.set(key, []);
        store.byDistrictCategory.get(key).push(p);
      });

      store.subByCategory = store.categories.map(() => []);
      store.subs.forEach((s, i) => store.subByCategory[s.ci].push({ index: i, name: s.name, count: s.count }));

      return store;
    });
  };

  POI.catName = i => (store.categories[i] ? store.categories[i].name : '');
  POI.districtName = i => (store.districts[i] ? store.districts[i].name : '');
  POI.districtIndex = name => store.districts.findIndex(d => d.name === name);
  POI.districtInfo = name => store.districts[POI.districtIndex(name)];

  POI.categoryCount = ci => store.categories[ci].count;

  /* 取某个范围（区县 / 类别 / 子类）下的点位集合
     scope.district 用区县名（便于面包屑与分享链接），这里换成下标查索引 */
  POI.selectPoints = function (scope) {
    const { district, category, sub } = scope;
    const di = district == null ? null : POI.districtIndex(district);
    if (sub != null) {
      let list = store.bySub[sub] || [];
      if (category != null) list = list.filter(p => p.ci === category);
      if (di != null && di >= 0) list = list.filter(p => p.di === di);
      return list;
    }
    if (category != null && di != null && di >= 0) {
      return store.byDistrictCategory.get(di + '|' + category) || [];
    }
    if (category != null) return store.byCategory[category] || [];
    if (di != null && di >= 0) return store.byDistrict[di] || [];
    return store.points;
  };

  /* 统计一组点位的类别构成，返回 [{name, count, ci}] */
  POI.categoryBreakdown = function (points) {
    const counts = new Map();
    points.forEach(p => counts.set(p.ci, (counts.get(p.ci) || 0) + 1));
    return [...counts.entries()]
      .map(([ci, count]) => ({ ci, name: POI.catName(ci), count }))
      .sort((a, b) => b.count - a.count);
  };

  /* 统计一组点位的子类构成 */
  POI.subBreakdown = function (points, limit) {
    const counts = new Map();
    points.forEach(p => counts.set(p.si, (counts.get(p.si) || 0) + 1));
    let rows = [...counts.entries()]
      .map(([si, count]) => ({ si, name: store.subs[si].name, count, ci: store.subs[si].ci }))
      .sort((a, b) => b.count - a.count);
    if (limit && rows.length > limit) {
      const head = rows.slice(0, limit - 1);
      const rest = rows.slice(limit - 1);
      head.push({ si: -1, name: '其他子类', count: rest.reduce((s, r) => s + r.count, 0), ci: head[0] ? head[0].ci : 0, merged: rest.length });
      rows = head;
    }
    return rows;
  };

  /* 统计一组点位的格网（全部格子，不受 Top N 限制） */
  POI.gridCells = function (points) {
    const step = store.meta.gridDeg;
    const cells = new Map();
    points.forEach(p => {
      const gx = Math.floor(p.lon / step);
      const gy = Math.floor(p.lat / step);
      const key = gx + '|' + gy;
      let cell = cells.get(key);
      if (!cell) {
        cell = { lon: (gx + 0.5) * step, lat: (gy + 0.5) * step, count: 0, cats: new Map() };
        cells.set(key, cell);
      }
      cell.count += 1;
      cell.cats.set(p.ci, (cell.cats.get(p.ci) || 0) + 1);
    });
    return [...cells.values()].map(c => {
      const top = [...c.cats.entries()].sort((a, b) => b[1] - a[1])[0];
      return { lon: c.lon, lat: c.lat, count: c.count, ci: top[0] };
    });
  };

  /* 统计一组点位的格网热点 */
  POI.hotCells = function (points, limit) {
    return POI.gridCells(points).sort((a, b) => b.count - a.count).slice(0, limit);
  };

  /* 统计一组点位在区县上的分布，按 districts 顺序返回 */
  POI.districtBreakdown = function (points) {
    const counts = new Array(store.districts.length).fill(0);
    points.forEach(p => { counts[p.di] += 1; });
    return store.districts.map((d, i) => ({ di: i, name: d.name, count: counts[i], density: d.density }))
      .filter(d => d.count > 0)
      .sort((a, b) => b.count - a.count);
  };

  /* 点落在哪个区：用于格网点击时判断归属 */
  POI.districtOfPoint = function (lon, lat) {
    for (const feature of store.geo.features) {
      if (d3.geoContains(feature, [lon, lat])) return feature.properties.name;
    }
    return null;
  };
})(window.POI);

// 同名商圈按区分开统计，位置取样本中心附近的实际设施。
POI.areas = function(points) {
  const groups = d3.groups(points.filter(p => p.area), p => p.di + '|' + p.area);
  return groups.map(([, members]) => {
    const x = d3.mean(members, p => p.lon), y = d3.mean(members, p => p.lat);
    const center = d3.least(members, p => (p.lon-x)**2 + (p.lat-y)**2);
    const ci = d3.rollups(members, v => v.length, p => p.ci).sort((a,b) => b[1]-a[1])[0][0];
    return {lon:center.lon, lat:center.lat, name:center.area, members, ci,
      district:POI.store.districts[center.di].name, count:members.length};
  }).sort((a,b) => b.count-a.count);
};
POI.heatKey = '<div>当前视野内的设施密度</div><div class="ramp"><span>稀疏</span><i style="background:linear-gradient(90deg,#48bcb6,#ffe386,#ff913c,#cc223a);min-width:95px"></i><span>密集</span></div>';
