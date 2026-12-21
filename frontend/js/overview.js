/* ============================================================
   主视图（第一层）：一张主地图 + 两张条形图
   刻意只保留三张图，细节留给下钻工作台，避免首页堆图。
   ============================================================ */
(function (POI) {
  'use strict';

  const view = {
    map: null,
    distMetric: 'count',
    layer: 'grid'
  };

  function renderKpis() {
    const store = POI.store;
    const densest = store.districts.slice().sort((a, b) => b.density - a.density)[0];
    const clusters = POI.areas(store.points).length;
    const items = [
      { label: 'POI 记录', value: POI.fmt(store.total), unit: '条' },
      { label: '区县', value: store.districts.length, unit: '个' },
      { label: '一级类别', value: store.categories.length, unit: '类' },
      { label: '密度最高', value: densest.name.replace('区', ''), unit: `${densest.density} 个/km²` },
      { label: '商圈', value: clusters, unit: '处' }
    ];
    const sel = d3.select('#kpis').selectAll('dl.kpi').data(items);
    const enter = sel.enter().append('dl').attr('class', 'kpi');
    enter.append('dt');
    enter.append('dd');
    const all = enter.merge(sel);
    all.select('dt').text(d => d.label);
    all.select('dd').html(d => `${d.value}<small>${d.unit}</small>`);
  }

  function renderCatChart() {
    const store = POI.store;
    const items = store.categories.map((c, i) => ({
      key: c.name, name: c.name, value: c.count, ci: i
    }));
    d3.select('#cat-tag').text(`共 ${store.categories.length} 类`);
    POI.horizontalBars('#chart-cat', items, {
      rowHeight: 27,
      labelWidth: 118,
      color: d => POI.catColor(d.ci),
      onClick: d => POI.app.open({ category: d.ci })
    });
  }

  function renderDistChart() {
    const store = POI.store;
    const metric = view.distMetric;
    const metricMeta = {
      count: { label: '按 POI 数量排序', fmt: v => POI.fmt(v) },
      density: { label: '按每平方公里 POI 数排序', fmt: v => v.toFixed(1) },
      diversity: { label: '类型多样性（0–1，越高越混合）', fmt: v => v.toFixed(2) }
    }[metric];

    const items = store.districts
      .map(d => ({ key: d.name, name: d.name, value: d[metric], info: d }))
      .sort((a, b) => b.value - a.value);

    d3.select('#dist-sub').text(metricMeta.label);
    POI.horizontalBars('#chart-dist', items, {
      rowHeight: 27,
      labelWidth: 76,
      color: d => d.name === items[0].name ? '#b4472e' : '#6d8a7a',
      valueFormat: v => metricMeta.fmt(v),
      onClick: d => POI.app.open({ district: d.name })
    });
  }

  function renderLegend() {
    const box = d3.select('#map-legend');
    box.html('');
    if (view.layer === 'grid') {
      box.html(POI.heatKey);
    } else if (view.layer === 'cluster') {
      box.text('商圈名 · 设施数（仅统计有商圈信息的样本）');
    } else {
      const top = POI.store.categories.slice(0, 6);
      box.html(`<div class="legend-dots">${top.map((c, i) =>
        `<span><b style="background:${POI.catColor(i)}"></b>${c.name}</span>`).join('')}
        <span>其余按色板轮换</span></div>`);
    }
  }

  function initMap() {
    const store = POI.store;
    const bounds = d3.geoBounds(store.geo);
    view.map = POI.createMap({
      svg: '#map',
      tip: '#tip',
      bbox: [bounds[0][0], bounds[0][1], bounds[1][0], bounds[1][1]],
      layer: 'grid',
      base: 'road',
      onDistrict: name => POI.app.open({ district: name }),
      onCell: cell => {
        const district = POI.districtOfPoint(cell.lon, cell.lat);
        if (district) POI.app.open({ district });
      },
      onCluster: cluster => POI.app.open({ district: cluster.district })
    });

    view.map.setPoints(store.points, p => POI.catColor(p.ci));
    
    view.map.setClusters(POI.areas(store.points));
    view.map.setLayer(view.layer);
    renderLegend();
  }

  function bindControls() {
    d3.select('#layer-switch').on('click', event => {
      const btn = event.target.closest('button');
      if (!btn) return;
      view.layer = btn.dataset.layer;
      d3.selectAll('#layer-switch button').classed('on', false);
      d3.select(btn).classed('on', true);
      view.map.setLayer(view.layer);
      renderLegend();
      const hint = {
        grid: '颜色越红，附近设施越密集。点击行政区查看详情',
        cluster: '数字表示商圈内的设施数。放大查看更多，点击进入所属区',
        point: '逐条设施点位，颜色表示一级类别；点击区县进入下一层'
      }[view.layer];
      d3.select('#map-sub').text(hint);
    });

    d3.select('#base-switch').on('click', event => {
      const btn = event.target.closest('button');
      if (!btn) return;
      d3.selectAll('#base-switch button').classed('on', false);
      d3.select(btn).classed('on', true);
      view.map.setBase(btn.dataset.base);
    });

    d3.select('#dist-metric').on('click', event => {
      const btn = event.target.closest('button');
      if (!btn) return;
      view.distMetric = btn.dataset.metric;
      d3.selectAll('#dist-metric button').classed('on', false);
      d3.select(btn).classed('on', true);
      renderDistChart();
    });

    d3.select('#zoom-in').on('click', () => view.map.zoomBy(1.6));
    d3.select('#zoom-out').on('click', () => view.map.zoomBy(1 / 1.6));
    d3.select('#zoom-reset').on('click', () => view.map.reset());
  }

  function init() {
    const store = POI.store;
    d3.select('#meta-source').text(
      `${store.meta.source} · ${POI.fmt(store.total)} 条 · 生成于 ${store.meta.generatedAt}`
    );
    d3.select('#foot-note').text(
      `商圈按区统计，未标注商圈的设施仍计入热力图。密度 = POI 数 / 行政区统计面积；` +
      `多样性为归一化香农熵。原始 ${POI.fmt(store.meta.inputRows || store.total)} 条，` +
      `去重与校验后保留 ${POI.fmt(store.total)} 条（详见 cleaning_report.json）。` +
      '点位分布只反映 POI 采样结果，不代表人口覆盖或设施可达性。'
    );
    renderKpis();
    renderCatChart();
    renderDistChart();
    initMap();
    bindControls();
    POI.initSearch(view.map);
    const buttons = d3.selectAll('#ranking button');
    buttons.on('click', function () {
      const byArea = this.dataset.panel === 'areas';
      buttons.classed('on', function () { return this.dataset.panel === (byArea ? 'areas' : 'types'); })
        .attr('aria-pressed', function () { return this.classList.contains('on'); });
      document.getElementById('areas').hidden = !byArea;
      document.getElementById('types').hidden = byArea;
      if (byArea) renderDistChart();
      else renderCatChart();
    });

    const redraw = POI.debounce(() => {
      renderCatChart();
      renderDistChart();
    }, 180);
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(redraw);
      ro.observe(document.querySelector('.side'));

      const mapRedraw = POI.debounce(() => view.map.resize(), 160);
      new ResizeObserver(mapRedraw).observe(document.querySelector('.panel-map .map-wrap'));
    }
  }

  POI.overview = { init, renderKpis };
})(window.POI);
