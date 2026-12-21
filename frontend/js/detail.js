/* ============================================================
   下钻工作台：第二层（区县 / 类型）与第三层（类型 → 子类 → 设施）
   同一个范围对象 scope 驱动三块内容：
     左：局部地图（随范围重新定位）
     右上：矩形树图（结构，可继续点进下一层）
     右下：对照面板（热点 / 区县对比 / 设施明细）
   ============================================================ */
(function (POI) {
  'use strict';

  const view = {
    scope: null,
    map: null,
    layer: 'point',
    subColors: new Map(),
    flatSubs: false
  };

  function scopePoints(scope) {
    return POI.selectPoints(scope);
  }

  function scopeBBox(scope, points) {
    if (scope.district) {
      const info = POI.districtInfo(scope.district);
      if (info && info.bbox) return info.bbox;
    }
    if (!points.length) {
      const b = POI.store.meta.bbox;
      return b;
    }
    const pad = scope.category != null ? 0.012 : 0.02;
    return [
      d3.min(points, p => p.lon) - pad,
      d3.min(points, p => p.lat) - pad,
      d3.max(points, p => p.lon) + pad,
      d3.max(points, p => p.lat) + pad
    ];
  }

  /* 子类配色：同一类别下的子类要能区分开，所以用不同色相，
     不再是同一红色系的深浅（那在树图里几乎分不出块）。
     顺序按数量从大到小配，保证"最大的子类"永远是第一个颜色，
     地图点位、树图色块、图例三处取同一份颜色。 */
  const SUB_PALETTE = [
    '#a8472f', '#3f6f8a', '#6d8a5a', '#c08a2e', '#7a5f9e',
    '#2f7f74', '#a85b7a', '#5b6b8a', '#8a6a4f', '#b06a2c',
    '#7d8c3f', '#9c5f8a'
  ];

  function buildSubColors(points, category) {
    view.subColors.clear();
    view.flatSubs = category != null;
    if (category == null) return;
    /* 排序用"全市该类别"的点位，而不是当前区县的点位：
       否则同一个子类在浦东和闵行会拿到不同颜色，跨层跳转会看着像换了对象 */
    const base = (POI.store.byCategory[category] && POI.store.byCategory[category].length)
      ? POI.store.byCategory[category]
      : points;
    const subs = POI.subBreakdown(base).filter(s => s.si >= 0);
    subs.forEach((s, i) => {
      view.subColors.set(s.si, SUB_PALETTE[i % SUB_PALETTE.length]);
    });
  }

  function pointColor(scope) {
    if (scope.sub != null) {
      const c = view.subColors.get(scope.sub);
      return () => (c ? POI.hexToRgba(c, 0.9) : '#b4472e');
    }
    if (scope.category != null) {
      return p => view.subColors.get(p.si) || POI.catColor(p.ci);
    }
    return p => POI.catColor(p.ci);
  }

  /* ---------------- 结构树：决定树图展示什么 ---------------- */
  function structureTree(scope, points) {
    if (scope.sub != null) {
      // 第三层：这个子类分布在哪些区
      return {
        name: '区县分布',
        children: POI.districtBreakdown(points).map(d => ({
          name: d.name, count: d.count, di: d.di, kind: 'district'
        }))
      };
    }

    if (scope.category != null) {
      // 第二层下半：类别内部的子类构成
      const subs = POI.subBreakdown(points);
      return {
        name: '子类构成',
        children: subs.map(s => ({
          name: s.name, count: s.count, si: s.si, ci: s.ci, kind: 'sub'
        }))
      };
    }

    const cats = POI.categoryBreakdown(points);
    return {
      name: '类别结构',
      children: cats.map(c => {
        const childPoints = c.ci < 0 ? [] : points.filter(p => p.ci === c.ci);
        const subs = POI.subBreakdown(childPoints);
        return {
          name: c.name,
          count: c.count,
          ci: c.ci,
          kind: 'category',
          children: subs.map(s => ({
            name: s.name, count: s.count, si: s.si, ci: c.ci, kind: 'sub'
          }))
        };
      })
    };
  }

  function colorForNode(d) {
    if (d.kind === 'district') return '#8a6a4f';
    // 单类别视角：每个子类一个独立色相
    if (d.kind === 'sub' && view.flatSubs && view.subColors.has(d.si)) {
      return view.subColors.get(d.si);
    }
    // 多类别视角：外层按类别色，内层沿用类别色（结构归组更清楚）
    if (d.ci != null && d.ci >= 0) return POI.catColor(d.ci);
    return '#9a9186';
  }

  /* ---------------- 面包屑 ---------------- */
  function renderCrumbs(scope) {
    const crumbs = [{ label: '上海市', next: {} }];
    if (scope.district) crumbs.push({ label: scope.district, next: { district: scope.district } });
    if (scope.category != null) {
      crumbs.push({
        label: POI.catName(scope.category),
        next: { district: scope.district, category: scope.category }
      });
    }
    if (scope.sub != null) {
      crumbs.push({
        label: POI.store.subs[scope.sub].name,
        next: { district: scope.district, category: scope.category, sub: scope.sub }
      });
    }

    const nav = d3.select('#crumbs').html('');
    crumbs.forEach((c, i) => {
      if (i > 0) nav.append('span').attr('class', 'sep').text('›');
      const isLast = i === crumbs.length - 1;
      nav.append('button')
        .attr('aria-current', isLast ? 'true' : 'false')
        .text(c.label)
        .on('click', () => { if (!isLast) POI.app.open(c.next); });
    });

    const depth = crumbs.length;
    d3.select('#stage-level').text(`第 ${depth} 层 · ${isLastLabel(scope)}`);
  }

  function isLastLabel(scope) {
    if (scope.sub != null) return '设施';
    if (scope.category != null) return '子类结构';
    if (scope.district) return '区县内部';
    return '类型分布';
  }

  /* 归一化香农熵：0 表示只有一种，1 表示完全均匀 */
  function diversity(points, field) {
    const counts = new Map();
    points.forEach(p => counts.set(p[field], (counts.get(p[field]) || 0) + 1));
    const k = counts.size;
    if (k < 2) return 0;
    const n = points.length;
    let h = 0;
    counts.forEach(v => { const q = v / n; h -= q * Math.log(q); });
    return h / Math.log(field === 'ci' ? POI.store.categories.length : k);
  }

  /* ---------------- 指标条 ---------------- */
  function renderKpis(scope, points) {
    const store = POI.store;
    const info = scope.district ? POI.districtInfo(scope.district) : null;
    const cats = POI.categoryBreakdown(points);
    const subs = POI.subBreakdown(points).filter(s => s.si >= 0);
    const clusters = POI.areas(points).length;
    const items = [
      ['记录数', POI.fmt(points.length)],
      ['占全市', POI.pct(points.length, store.total)]
    ];
    if (scope.category != null) items.push(['覆盖子类', `${subs.length} 类`]);
    else items.push(['覆盖类别', `${cats.length} 类`]);
    items.push(['商圈', `${clusters} 处`]);
    if (info) {
      items.push(['区面积', `${info.areaKm2} km²`]);
      items.push(['密度', `${(points.length / info.areaKm2).toFixed(1)} 个/km²`]);
      if (scope.sub != null && scope.category != null) {
        const local = store.byDistrictCategory.get(points[0]?.di + '|' + scope.category) || [];
        items.push(['区内类别占比', POI.pct(points.length, local.length)]);
      } else {
        items.push([
          scope.category != null ? '子类多样性' : '类型多样性',
          diversity(points, scope.category != null ? 'si' : 'ci').toFixed(2)
        ]);
      }
    }
    if (scope.category == null && cats.length) items.push(['首位类型', cats[0].name]);
    if (scope.category != null && subs.length) items.push(['首位子类', subs[0].name]);

    const sel = d3.select('#stage-kpis').selectAll('div').data(items);
    sel.join('div').html(d => `<span>${d[0]}</span> <b>${d[1]}</b>`);
  }

  function focusArea(area) {
    view.layer = 'point';
    d3.selectAll('#stage-layer button').classed('on', function(){ return this.dataset.slayer==='point'; });
    view.map.setLayer('point').setPoints(area.members, pointColor(view.scope));
    view.map.fit(scopeBBox({},area.members));
    d3.select('#stage-map-title').text(area.name+' · '+area.count+' 个设施');
    d3.select('#stage-map-sub').text('仅地图聚焦该商圈，点击「点位」恢复全部设施');
    d3.select('#stage-legend').text('每个圆点代表一个设施，悬停查看名称');
  }

  /* ---------------- 地图 ---------------- */
  function renderMap(scope, points) {
    if (!view.map) {
      view.map = POI.createMap({
        svg: '#stage-map',
        tip: '#stage-tip',
        layer: view.layer,
        base: 'road',
        onCluster: focusArea,
        onDistrict: name => POI.app.open({ district: name })
      });
    }
    // 先确定视窗与投影，再挂图层，避免在投影未就绪时绘制
    const bbox = scopeBBox(scope, points);
    view.map.fit(bbox);
    view.map.setActive(scope.district || null);
    view.map.setLabelFeatures(!scope.district);
    view.map.setPoints(points, pointColor(scope));

    view.map.setClusters(POI.areas(points));
    view.map.setLayer(view.layer);

    const title = scope.sub != null
      ? `${POI.store.subs[scope.sub].name} · 点位分布`
      : scope.category != null
        ? `${POI.catName(scope.category)} · 点位分布`
        : `${scope.district || '上海市'} · 点位分布`;
    d3.select('#stage-map-title').text(title);
    d3.select('#stage-map-sub').text(
      scope.category != null
        ? '颜色区分该类别下的子类，越深表示数量越多；悬停可看设施名称'
        : '颜色表示一级类别；悬停查看设施与地址'
    );

    const legend = d3.select('#stage-legend').html('');
    if (view.layer === 'grid') {
      d3.select('#stage-map-title').text(title.replace('点位分布','设施热力图'));
      d3.select('#stage-map-sub').text('颜色越红，当前筛选范围内的设施越密集');
      legend.html(POI.heatKey);
    } else if (view.layer === 'cluster') {
      d3.select('#stage-map-title').text(title.replace('点位分布','热门商圈'));
      d3.select('#stage-map-sub').text('放大查看更多商圈，点击名称查看商圈内的设施');
      legend.text(points.some(p=>p.area) ? '商圈名 · 设施数（仅统计已标注商圈的记录）' : '没有商圈信息，请切换至点位或热力图');
    } else if (scope.category != null) {
      const subs = POI.subBreakdown(points).filter(s => s.si >= 0).slice(0, 6);
      legend.html(`<div class="legend-dots">${subs.map(s =>
        `<span><b style="background:${view.subColors.get(s.si) || '#b4472e'}"></b>${s.name}</span>`).join('')}</div>`);
    } else {
      const cats = POI.categoryBreakdown(points).slice(0, 5);
      legend.html(`<div class="legend-dots">${cats.map(c =>
        `<span><b style="background:${POI.catColor(c.ci)}"></b>${c.name}</span>`).join('')}</div>`);
    }
  }

  /* 结构图高度：只按窗口高度取一个稳定值。
     早先取 panel.clientHeight，但面板高度又由 svg 高度决定，
     两边互相喂养，点进子类层会看到色块越画越大 */
  function structHeight() {
    const vh = window.innerHeight || 900;
    return Math.max(240, Math.min(Math.round(vh * 0.34), 400));
  }

  /* ---------------- 结构树图 ---------------- */
  function renderStructure(scope, points) {
    /* 第三层：这个子类落在哪些区 —— 用条形榜比色块更好读，也不用再分两组颜色 */
    if (scope.sub != null) {
      /* 这里是条形图，必须先把上一步树图的色块和文字清掉，
         否则子类名称会压在柱子上，看起来像被柱子挡住 */
      d3.select('#chart-struct').selectAll('*').remove();
      const title = '区县分布';
      d3.select('#struct-title').text(title);
      d3.select('#struct-sub').text('全市范围内该子类落在各区县的数量，点击换区县');
      const citySub = (POI.store.bySub[scope.sub] || [])
        .filter(p => scope.category == null || p.ci === scope.category);
      const rows = POI.districtBreakdown(citySub);
      const avail = structHeight();
      POI.horizontalBars('#chart-struct', rows.map(d => ({
        key: d.name, name: d.name, value: d.count,
        highlight: d.name === scope.district
      })), {
        rowHeight: Math.max(20, Math.min(26, avail / Math.max(1, rows.length))),
        labelWidth: 80,
        color: d => d.highlight ? '#b4472e' : '#8a6a4f',
        onClick: d => POI.app.open({ district: d.name, category: scope.category, sub: scope.sub })
      });
      return;
    }

    const tree = structureTree(scope, points);
    const title = scope.sub != null ? '区县分布' : scope.category != null ? '子类构成' : '类别 → 子类';
    const sub = scope.sub != null
      ? '这个子类在各区县的落点数量'
      : scope.category != null
        ? '面积表示子类数量，点击进入设施明细'
        : '外层为一级类别，内层为主要子类；点外层看类别，点内层直接到子类';
    d3.select('#struct-title').text(title);
    d3.select('#struct-sub').text(sub);

    POI.treemap('#chart-struct', tree, {
      height: structHeight(),
      colorOf: colorForNode,
      onGroup: d => {
        if (d.kind === 'category' && d.ci >= 0) POI.app.open({ district: scope.district, category: d.ci });
        else if (d.kind === 'sub') POI.app.open({ district: scope.district, category: d.ci, sub: d.si });
        else if (d.kind === 'district') POI.app.open({ district: d.name });
      },
      onLeaf: d => {
        if (d.kind === 'sub') POI.app.open({ district: scope.district, category: d.ci, sub: d.si });
        else if (d.kind === 'district') POI.app.open({ district: d.name });
        else if (d.kind === 'category' && d.ci >= 0) POI.app.open({ district: scope.district, category: d.ci });
      }
    });
  }

  /* ---------------- 对照面板 ---------------- */
  function renderContext(scope, points) {
    const body = d3.select('#context-body');
    const title = d3.select('#context-title');
    const sub = d3.select('#context-sub');
    body.html('');

    if (scope.sub != null) {
      title.text('设施明细');
      sub.text('该子类的前 12 条记录');
      POI.facilityList('#context-body', points, { limit: 12 });
      return;
    }

    if (scope.category != null) {
      title.text('区县对比');
      sub.text(`${POI.catName(scope.category)} 在全市各区县的数量，当前区高亮`);
      const rows = POI.districtBreakdown(POI.store.byCategory[scope.category] || []);
      const svg = body.append('svg').attr('class', 'chart');
      POI.horizontalBars(svg.node(), rows.map((d, i) => ({
        key: d.name, name: d.name, value: d.count,
        highlight: d.name === scope.district
      })), {
        rowHeight: 20,
        labelWidth: 78,
        color: d => d.highlight ? '#b4472e' : '#6d8a7a',
        onClick: d => POI.app.open({ district: d.name, category: scope.category })
      });
      return;
    }

    title.text('商圈排行');
    sub.text('按已标注商圈的设施数量排序，点击查看点位');
    POI.hotspotList('#context-body', POI.areas(points), {limit:8, onSelect:focusArea});
  }

  /* ---------------- 入口 ---------------- */
  function render(scope) {
    view.scope = scope;
    const points = scopePoints(scope);
    buildSubColors(points, scope.category);
    renderCrumbs(scope);
    renderKpis(scope, points);
    renderMap(scope, points);
    renderStructure(scope, points);
    renderContext(scope, points);
  }

  function setLayer(layer) {
    view.layer = layer;
    if (view.scope) renderMap(view.scope, scopePoints(view.scope));
  }

  function init() {
    d3.select('#stage-layer').on('click', event => {
      const btn = event.target.closest('button');
      if (!btn) return;
      d3.selectAll('#stage-layer button').classed('on', false);
      d3.select(btn).classed('on', true);
      setLayer(btn.dataset.slayer);
    });

    /* 只监听窗口尺寸：内容高度变化（树图/明细变长）不应该触发重绘，
       否则 ResizeObserver 会自己触发自己，色块越画越大 */
    let lastW = window.innerWidth;
    const redraw = POI.debounce(() => {
      const w = window.innerWidth;
      if (Math.abs(w - lastW) < 6) return;
      lastW = w;
      if (view.scope) {
        const points = scopePoints(view.scope);
        renderStructure(view.scope, points);
        renderContext(view.scope, points);
        renderMap(view.scope, points);
      }
    }, 200);
    window.addEventListener('resize', redraw);
    window.addEventListener('orientationchange', redraw);
  }

  POI.detail = { init, render, setLayer };
})(window.POI);
