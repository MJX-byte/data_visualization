/* ============================================================
   图表：横向条形图 / 两级矩形树图 / 热点列表 / 明细列表
   全部用 d3 直接操作 SVG，不引入图表库，方便按层级重绘。
   ============================================================ */
(function (POI) {
  'use strict';

  /* ---------------- 横向条形图 ---------------- */
  POI.horizontalBars = function (svgSel, items, opts) {
    const o = Object.assign({
      rowHeight: 24,
      labelWidth: 96,
      onClick: null,
      valueFormat: v => POI.fmt(v),
      color: () => '#b4472e',
      highlight: null,
      minHeight: 0
    }, opts || {});

    const svg = d3.select(svgSel);
    const width = svg.node().clientWidth || 360;
    const height = Math.max(o.minHeight, items.length * o.rowHeight + 6);
    svg.attr('viewBox', `0 0 ${width} ${height}`).attr('height', height).attr('width', '100%');

    const labelW = Math.min(o.labelWidth, width * 0.42);
    const valueW = 56;
    const x = d3.scaleLinear()
      .domain([0, d3.max(items, d => d.value) || 1])
      .range([0, Math.max(20, width - labelW - valueW)]);

    const rowH = o.rowHeight;
    const barH = Math.max(8, rowH - 10);

    const rows = svg.selectAll('g.row').data(items, d => d.key != null ? d.key : d.name);
    rows.exit().remove();

    const enter = rows.enter().append('g').attr('class', 'row');
    enter.append('rect').attr('class', 'bar-track');
    enter.append('rect').attr('class', 'bar');
    enter.append('text').attr('class', 'bar-label');
    enter.append('text').attr('class', 'bar-value');

    const all = enter.merge(rows)
      .attr('transform', (d, i) => `translate(0,${i * rowH + 3})`)
      .style('cursor', o.onClick ? 'pointer' : 'default');

    if (o.onClick) {
      all.attr('role', 'button').attr('tabindex', 0)
        .attr('aria-label', d => d.name + ' ' + o.valueFormat(d.value, d))
        .on('keydown', (event, d) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            o.onClick(d);
          }
        });
    }
    all.select('.bar-track')
      .attr('x', labelW).attr('y', 0)
      .attr('width', Math.max(20, width - labelW - valueW))
      .attr('height', barH)
      .attr('rx', 2);

    all.select('.bar')
      .attr('x', labelW).attr('y', 0)
      .attr('height', barH)
      .attr('width', d => Math.max(2, x(d.value)))
      .attr('rx', 2)
      .attr('fill', d => o.color(d))
      .attr('fill-opacity', d => (o.highlight && d.name !== o.highlight) ? 0.45 : 0.92);

    all.select('.bar-label')
      .attr('x', labelW - 8)
      .attr('y', barH / 2)
      .attr('dy', '0.35em')
      .attr('text-anchor', 'end')
      .text(d => POI.truncate(d.name, Math.floor(labelW / 11.5)))
      .attr('font-weight', d => d.name === o.highlight ? 600 : 400);

    all.select('.bar-value')
      .attr('x', width - 2)
      .attr('y', barH / 2)
      .attr('dy', '0.35em')
      .attr('text-anchor', 'end')
      .text(d => o.valueFormat(d.value, d));

    if (o.onClick) {
      all.on('click', (event, d) => o.onClick(d))
        .on('mouseenter', function () { d3.select(this).select('.bar').attr('fill-opacity', 1); })
        .on('mouseleave', function () {
          d3.select(this).select('.bar').attr('fill-opacity', d => (o.highlight && d.name !== o.highlight) ? 0.45 : 0.92);
        });
    }
    return height;
  };

  function inkOn(hex) {
    const c = d3.color(hex);
    if (!c) return '#fff';
    const lum = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
    return lum > 0.62 ? '#3b3229' : '#ffffff';
  }

  /* ---------------- 两级矩形树图 ---------------- */
  POI.treemap = function (svgSel, tree, opts) {
    const o = Object.assign({
      height: 300,
      onGroup: null,
      onLeaf: null,
      colorOf: d => '#2f6f8f'
    }, opts || {});

    const svg = d3.select(svgSel);
    const width = svg.node().clientWidth || 380;
    const height = o.height;
    svg.attr('viewBox', `0 0 ${width} ${height}`).attr('height', height).attr('width', '100%');
    svg.selectAll('*').remove();

    if (!tree || !tree.children || !tree.children.length) {
      svg.append('text').attr('class', 'empty-note').attr('x', 4).attr('y', 20).text('该范围没有可展示的类型');
      return;
    }

    const root = d3.hierarchy(tree).sum(d => d.children?.length ? 0 : (d.count || 0)).sort((a, b) => b.value - a.value);
    const nested = root.height > 1;

    d3.treemap()
      .tile(d3.treemapSquarify.ratio(1.2))
      .size([width, height])
      .paddingOuter(1)
      .paddingInner(nested ? 1.5 : 2)
      .paddingTop(d => (nested && d.depth === 1 && d.children) ? 15 : 1)
      .round(true)(root);

    /* 文字裁剪：色块窄的时候宁可截断，也不要糊到隔壁色块上 */
    const defs = svg.append('defs');
    const clipId = 'tmclip' + Math.random().toString(36).slice(2, 7);
    function clipFor(box, suffix) {
      if (!box || !isFinite(box.x0) || !isFinite(box.y0)) return null;
      const w = box.x1 - box.x0;
      const h = box.y1 - box.y0;
      if (!(w > 2) || !(h > 2)) return null;
      const id = `${clipId}-${suffix}`;
      defs.append('clipPath').attr('id', id).append('rect')
        .attr('x', box.x0 + 1).attr('y', box.y0 + 1)
        .attr('width', w - 2)
        .attr('height', h - 2);
      return `url(#${id})`;
    }

    const groupG = svg.append('g');
    const leafG = svg.append('g');

    if (nested) {
      const groups = root.children;
      const gSel = groupG.selectAll('g').data(groups).join('g');
      gSel.append('rect')
        .attr('x', d => d.x0).attr('y', d => d.y0)
        .attr('width', d => Math.max(0, d.x1 - d.x0))
        .attr('height', d => Math.max(0, d.y1 - d.y0))
        .attr('rx', 3)
        .attr('fill', d => POI.hexToRgba(o.colorOf(d.data), 0.16))
        .style('cursor', o.onGroup ? 'pointer' : 'default')
        .on('click', (event, d) => {
          if (!o.onGroup) return;
          event.stopPropagation();
          o.onGroup(d.data);
        });

      gSel.append('text')
        .attr('class', 'tm-title')
        .attr('x', d => d.x0 + 4)
        .attr('y', d => d.y0 + 11)
        .attr('clip-path', (d, i) => clipFor(d, 'g' + i))
        .text(d => {
          const w = d.x1 - d.x0;
          if (w < 34) return '';
          const count = POI.fmt(d.value);
          const withCount = w >= 82;
          const chars = Math.floor((w - 8 - (withCount ? count.length * 6.2 + 6 : 0)) / 10.2);
          if (chars < 1) return '';
          const name = POI.truncate(d.data.name, chars);
          return withCount ? `${name} ${count}` : name;
        });
    }

    const leaves = root.leaves().filter(d => d.data.count > 0);
    const lSel = leafG.selectAll('rect').data(leaves).join('rect')
      .attr('class', 'tm-leaf')
      .attr('x', d => d.x0 + 0.5).attr('y', d => d.y0 + 0.5)
      .attr('width', d => Math.max(0, d.x1 - d.x0 - 1))
      .attr('height', d => Math.max(0, d.y1 - d.y0 - 1))
      .attr('rx', 1.5)
      .attr('fill', d => {
        const base = o.colorOf(d.data);
        return nested ? POI.hexToRgba(base, 0.78) : base;
      })
      .on('click', (event, d) => {
        if (!o.onLeaf) return;
        event.stopPropagation();
        o.onLeaf(d.parent && d.parent.depth === 1 && nested ? d.data : d.data);
      });

    lSel.append('title').text(d => `${d.data.name}：${POI.fmt(d.data.count)} 个（${(d.value / root.value * 100).toFixed(1)}%）`);

    const lText = leafG.selectAll('text').data(leaves).join('text')
      .attr('class', 'tm-leaf-label')
      .attr('x', d => d.x0 + 4)
      .attr('y', d => d.y0 + 12.5)
      .attr('clip-path', (d, i) => clipFor(d, 'l' + i))
      .attr('fill', d => inkOn(o.colorOf(d.data)))
      .text(d => {
        const w = d.x1 - d.x0;
        const max = Math.floor((w - 8) / 9.5);
        /* 只留得下 1 个字就别写了，靠悬停的 <title> 看全名更清楚 */
        if (max < 2) return '';
        return POI.truncate(d.data.name, max);
      })
      .attr('display', d => (d.x1 - d.x0 < 42 || d.y1 - d.y0 < 16) ? 'none' : null);
  };

  /* ---------------- 热点列表（格网 Top N） ---------------- */
  POI.hotspotList = function (containerSel, cells, opts) {
    const o = Object.assign({ onSelect: null, limit: 8 }, opts || {});
    const root = d3.select(containerSel);
    root.selectAll('*').remove();

    const rows = cells.slice(0, o.limit);
    if (!rows.length) {
      root.append('p').attr('class', 'empty-note').text('当前范围没有商圈信息');
      return;
    }
    const max = d3.max(rows, d => d.count) || 1;

    const row = root.selectAll('div.hot-row').data(rows).join('div').attr('class', 'hot-row');
    row.append('span').attr('class', 'hot-rank').text((d, i) => String(i + 1).padStart(2, '0'));
    const name = row.append('span').attr('class', 'hot-name');
    name.append('i').style('background', d => POI.catColor(d.ci));
    name.append('span').text(d => d.name);
    row.append('span').attr('class', 'hot-val').text(d => POI.fmt(d.count) + ' 个');
    const bar = row.append('div').attr('class', 'hot-bar');
    bar.append('i').style('width', d => (d.count / max * 100) + '%')
      .style('background', d => POI.hexToRgba(POI.catColor(d.ci), 0.75));

    if (o.onSelect) {
      row.style('cursor', 'pointer').on('click', (event, d) => o.onSelect(d));
    }
  };

  /* ---------------- 设施明细 ---------------- */
  POI.facilityList = function (containerSel, points, opts) {
    const o = Object.assign({ limit: 12 }, opts || {});
    const root = d3.select(containerSel);
    root.selectAll('*').remove();

    if (!points.length) {
      root.append('p').attr('class', 'empty-note').text('当前筛选条件下没有设施');
      return;
    }
    const rows = points.slice(0, o.limit);
    const row = root.selectAll('div.fac-row').data(rows).join('div').attr('class', 'fac-row');
    const name = row.append('div').attr('class', 'fac-name');
    name.append('span').text(d => d.name);
    name.append('em').text(d => POI.catName(d.ci));
    row.append('div').attr('class', 'fac-addr')
      .text(d => `${POI.districtName(d.di)} · ${d.addr || '地址缺省'}`);
  };
})(window.POI);
