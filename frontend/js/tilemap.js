/* ============================================================
   D3 地图组件：高德栅格底图 + 区县面 + 格网 / 点位 / 聚集簇
   ------------------------------------------------------------
   坐标全部是 GCJ-02，和底图瓦片同源，不做任何偏移转换。
   瓦片按 Web Mercator 规则自行计算 z/x/y，再交给 d3 的投影对齐，
   所以瓦片与矢量图形共用一套坐标，缩放拖动时不会错位。
   ============================================================ */
(function (POI) {
  'use strict';

  const TILE_SIZE = 256;

  const BASE_URL = {
    road: (x, y, z, s) => `https://webrd0${s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`,
    sat: (x, y, z, s) => `https://webst0${s}.is.autonavi.com/appmaptile?style=6&x=${x}&y=${y}&z=${z}`
  };

  POI.createMap = function (opts) {
    const svg = d3.select(opts.svg);
    const wrap = svg.node().parentNode;
    const tip = opts.tip ? d3.select(opts.tip) : null;
    const uid = 'mapclip-' + Math.random().toString(36).slice(2, 8);

    const defs = svg.append('defs');
    const clipRect = defs.append('clipPath').attr('id', uid).append('rect');

    const root = svg.append('g').attr('clip-path', `url(#${uid})`);
    const gTiles = root.append('g').attr('class', 'tiles');
    const gDistrict = root.append('g').attr('class', 'districts');
    const gGrid = root.append('g').attr('class', 'grid-layer');
    const gPoints = root.append('g').attr('class', 'point-layer');
    const gClusters = root.append('g').attr('class', 'cluster-layer');
    const gLabels = root.append('g').attr('class', 'labels');

    const state = {
      w: 800, h: 600,
      bbox: null,
      projection: null,
      path: null,
      world: 1,
      transform: d3.zoomIdentity,
      layer: opts.layer || 'grid',
      base: opts.base || 'road',
      active: null,
      points: [],
      cells: [],
      clusters: [],
      pointColor: () => '#b4472e',
      labelFeatures: true
    };

    let tileTimer = null;
    let selected = null;
    const pin = svg.append('g').attr('pointer-events','none').attr('display','none');
    pin.append('circle').attr('r',17).attr('fill','#b4472e').attr('opacity',.25);
    pin.append('circle').attr('r',8).attr('fill','#b4472e').attr('stroke','white').attr('stroke-width',3);
    function positionPin() {
      if (!selected) return;
      const center = state.projection([selected.lon, selected.lat]);
      pin.attr('display',null).attr('transform','translate('+state.transform.apply(center)+')');
    }
    function locate(point) {
      selected = point;
      svg.interrupt();
      if (!point) {
        pin.attr('display','none');
        svg.call(zoom.transform,d3.zoomIdentity);
        return;
      }
      const [x,y] = state.projection([point.lon,point.lat]);
      const target = d3.zoomIdentity.translate(state.w/2,state.h*.55).scale(26).translate(-x,-y);
      svg.call(zoom.transform,target);
    }

    /* ---------------- 尺寸与投影 ---------------- */
    function measure() {
      state.w = Math.max(320, wrap.clientWidth);
      state.h = Math.max(280, wrap.clientHeight);
      svg.attr('viewBox', `0 0 ${state.w} ${state.h}`);
      clipRect.attr('x', 0).attr('y', 0).attr('width', state.w).attr('height', state.h);
    }

    function fit(bbox) {
      measure();
      state.bbox = bbox;
      const pad = 18;
      const corners = {
        type: 'MultiPoint',
        coordinates: [[bbox[0], bbox[3]], [bbox[2], bbox[1]]]
      };
      state.projection = d3.geoMercator().fitExtent(
        [[pad, pad], [state.w - pad, state.h - pad]], corners
      );
      state.world = 2 * Math.PI * state.projection.scale();
      state.path = d3.geoPath(state.projection);
      svg.call(zoom.transform, d3.zoomIdentity);
      drawAll();
    }

    /* ---------------- 瓦片底图 ---------------- */
    const MAX_LAT = 85.051129;

    function mercY(lat) {
      const r = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI / 180;
      return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
    }

    function mercLat(y) {
      return Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
    }

    function drawTiles() {
      if (state.base === 'none' || !state.projection) {
        gTiles.selectAll('image').remove();
        return;
      }
      const k = state.transform.k;
      const world = state.world;
      let z = Math.round(Math.log2(world * k / TILE_SIZE));
      z = Math.max(3, Math.min(17, z));
      const n = Math.pow(2, z);

      const [bx0, by0] = state.transform.invert([0, 0]);
      const [bx1, by1] = state.transform.invert([state.w, state.h]);
      const nw = state.projection.invert([bx0, by0]);
      const se = state.projection.invert([bx1, by1]);
      if (!nw || !se) return;

      const lonToX = lon => (lon + 180) / 360 * n;
      const tx0 = Math.floor(lonToX(Math.min(nw[0], se[0])));
      const tx1 = Math.floor(lonToX(Math.max(nw[0], se[0])));
      const ty0 = Math.floor(mercY(nw[1]) * n);
      const ty1 = Math.floor(mercY(se[1]) * n);

      // 瓦片尺寸由投影直接量出，避免 translate 偏移导致错位
      const lon0 = tx0 / n * 360 - 180;
      const lat0 = mercLat(ty0 / n);
      const origin = state.projection([lon0, lat0]);
      const edge = state.projection([lon0 + 360 / n, lat0]);

      const tiles = [];
      for (let tx = tx0; tx <= tx1; tx++) {
        for (let ty = ty0; ty <= ty1; ty++) {
          if (tx < 0 || tx >= n || ty < 0 || ty >= n) continue;
          tiles.push({ tx, ty, z });
        }
      }

      const size = edge[0] - origin[0];
      const sel = gTiles.selectAll('image').data(tiles, d => `${d.z}/${d.tx}/${d.ty}`);
      sel.exit().remove();
      sel.enter().append('image')
        .attr('preserveAspectRatio', 'none')
        .attr('opacity', state.base === 'sat' ? 0.92 : 1)
        .on('error', function () { d3.select(this).remove(); })
        .merge(sel)
        .attr('x', d => state.projection([d.tx / n * 360 - 180, mercLat(d.ty / n)])[0])
        .attr('y', d => state.projection([d.tx / n * 360 - 180, mercLat(d.ty / n)])[1])
        .attr('width', size + 0.6)
        .attr('height', size + 0.6)
        .attr('href', d => BASE_URL[state.base](d.tx, d.ty, d.z, 1 + ((d.tx + d.ty) % 4)));
    }

    function scheduleTiles() {
      if (tileTimer) clearTimeout(tileTimer);
      tileTimer = setTimeout(drawTiles, 90);
    }

    /* ---------------- 矢量图层 ---------------- */
    function drawDistricts() {
      if (!state.path) return;
      const geo = POI.store.geo;
      const sel = gDistrict.selectAll('path').data(geo.features, d => d.properties.name);
      sel.join('path')
        .attr('class', d => 'district' + (state.active === d.properties.name ? ' active' : (state.active ? ' dim' : '')))
        .attr('d', state.path)
        .on('click', (event, d) => {
          if (opts.onDistrict) opts.onDistrict(d.properties.name);
        })
        .on('mousemove', (event, d) => {
          if (!tip) return;
          const info = POI.districtInfo(d.properties.name) || {};
          showTip(event, `<b>${d.properties.name}</b><br>${POI.fmt(info.count || 0)} 个 POI · ${info.density || 0} 个/km²<br>首位类型：${info.topCategory || '—'}`);
        })
        .on('mouseleave', hideTip);

      const labels = gLabels.selectAll('text').data(geo.features, d => d.properties.name);
      labels.join('text')
        .attr('class', 'district-label')
        .attr('transform', d => {
          const c = state.path.centroid(d);
          return `translate(${c[0]},${c[1]})`;
        })
        .text(d => d.properties.name.replace(/区$/, ''))
        .attr('display', null);
      applyScale();
    }

    // 用屏幕坐标估计连续密度，缩放结束后按视野重新计算。
    function drawCells() {
      if (!state.projection || state.layer !== 'grid') return;
      const t = state.transform;
      const xy = state.points.map(p => t.apply(state.projection([p.lon,p.lat])))
        .filter(([x,y]) => x>-50 && x<state.w+50 && y>-50 && y<state.h+50);
      const density = d3.contourDensity().size([state.w,state.h]).bandwidth(12).cellSize(2).contours(xy);
      const colors = ['#48bcb6','#36ada1','#aed981','#ffe386','#ffb54d','#ff853b','#ef492d','#bb1636'];
      const contours = colors.map((color,i) => ({
        color, shape:density(density.max * ((i+1)/9)**2.4)
      }));
      gGrid.attr('transform', 'translate('+t.invertX(0)+','+t.invertY(0)+') scale('+1/t.k+')')
        .attr('pointer-events','none').attr('opacity',.87)
        .selectAll('path').data(xy.length ? contours : []).join('path')
        .attr('d',d=>d3.geoPath()(d.shape)).attr('fill',d=>d.color)
        .attr('opacity',(d,i)=>i<2 ? .34 : .82);
    }

    // 抵消地图组的缩放，屏幕半径从 1px 缓慢增至 1.5px。
    function pointRadius(k) {
      return Math.min(1.5, 1 + 0.1 * Math.log2(k)) / k;
    }

    function drawPoints() {
      if (!state.projection) return;
      const r = pointRadius(state.transform.k);
      const sel = gPoints.selectAll('circle').data(state.points);
      sel.join('circle')
        .attr('class', 'point')
        .attr('cx', d => state.projection([d.lon, d.lat])[0])
        .attr('cy', d => state.projection([d.lon, d.lat])[1])
        .attr('r', r)
        .attr('fill', d => state.pointColor(d))
        .attr('fill-opacity', 0.78)
        .on('mousemove', (event, d) => {
          if (!tip) return;
          const district = POI.districtName(d.di);
          showTip(event, `<b>${d.name}</b><br>${POI.catName(d.ci)} · ${district}<br>${POI.truncate(d.addr, 26)}`);
        })
        .on('mouseleave', hideTip);
    }

    function drawClusters() {
      if (!state.projection || state.layer !== 'cluster') return;
      const t = state.transform, placed = [];
      // 优先标出设施较多的商圈，避让重叠标签。放大后显示更多。
      for (const d of state.clusters) {
        const [x,y] = t.apply(state.projection([d.lon,d.lat]));
        if (x<4 || x>state.w-4 || y<35 || y>state.h-5) continue;
        const label = POI.truncate(d.name.replace('中国(上海)自由贸易试验区临港新片区','临港新片区'),7)+' · '+d.count;
        const w = Math.min(d.name.length,8)*12+String(d.count).length*8+32;
        const left = Math.max(3, Math.min(state.w-w-3, x-w/2));
        if (placed.some(r=>Math.abs(r.y-y)<38 && left<r.left+r.w+6 && left+w+6>r.left)) continue;
        placed.push({d,x,y,left,w,label});
      }
      const marks = gClusters.selectAll('g').data(placed).join(enter=>{
        const g=enter.append('g').attr('class','cluster');
        g.append('circle').attr('r',4).attr('fill','#b54125').attr('stroke','white');
        g.append('rect').attr('y',-32).attr('height',25).attr('rx',7)
          .attr('fill','#943b29').attr('stroke','white');
        g.append('text').attr('y',-15).attr('text-anchor','middle')
          .attr('font-size',12).attr('fill','white').attr('font-weight',600);
        return g;
      }).attr('transform',r=>'translate('+t.invertX(r.x)+','+t.invertY(r.y)+') scale('+1/t.k+')')
        .on('click',(e,r)=>{hideTip(); opts.onCluster?.(r.d);})
        .on('mousemove',(e,{d})=>{
          const name = document.createElement('span');
          name.textContent=d.name;
          showTip(e,'<b>'+name.innerHTML+'</b> · '+d.district+'<br>'+d.count+' 个设施 · 主要为'+POI.catName(d.ci));
        }).on('mouseleave',hideTip);
      marks.select('rect').attr('x',r=>r.left-r.x).attr('width',r=>r.w);
      marks.select('text').attr('x',r=>r.left-r.x+r.w/2).text(r=>r.label);
    }

    function applyScale() {
      if (!state.path) return;
      const k = state.transform.k;
      gPoints.selectAll('circle').attr('r', pointRadius(k));
      gLabels.selectAll('text')
        .attr('font-size', 10.5 / k)
        .attr('display', d => {
          if (!state.labelFeatures || k >= 3.4) return 'none';
          const info = POI.districtInfo(d.properties.name);
          // 中心城区面积小、标签会叠在一起，放大后再显示
          const small = info && info.areaKm2 < 45;
          return small && k < 1.8 ? 'none' : null;
        });
    }

    function updateLayerVisibility() {
      gLabels.style('display', state.layer === 'cluster' ? 'none' : null);
      drawCells();
      drawClusters();
      gGrid.style('display', state.layer === 'grid' ? null : 'none');
      gPoints.style('display', state.layer === 'point' ? null : 'none');
      gClusters.style('display', state.layer === 'cluster' ? null : 'none');
      if (opts.onLayerChange) opts.onLayerChange(state.layer);
    }

    function drawAll() {
      drawDistricts();
      drawPoints();
      updateLayerVisibility();
      drawTiles();
    }

    /* ---------------- 提示框 ---------------- */
    function showTip(event, html) {
      if (!tip) return;
      const box = wrap.getBoundingClientRect();
      tip.style('display', 'block')
        .style('left', (event.clientX - box.left) + 'px')
        .style('top', (event.clientY - box.top) + 'px')
        .html(html);
    }

    function hideTip() {
      if (tip) tip.style('display', 'none');
    }

    /* ---------------- 缩放 ---------------- */
    const zoom = d3.zoom()
      .scaleExtent([1, 42])
      .on('zoom', event => {
        state.transform = event.transform;
        positionPin();
        root.attr('transform', event.transform);
        scheduleTiles();
      })
      .on('end', () => {
        drawTiles();
        drawCells();
        drawClusters();
        applyScale();
      });

    svg.call(zoom).on('dblclick.zoom', null);

    /* ---------------- 对外接口 ---------------- */
    const api = {
      locate,
      fit(bbox) { fit(bbox); return api; },
      setLayer(layer) { state.layer = layer; updateLayerVisibility(); return api; },
      setBase(base) {
        state.base = base;
        if (base === 'none') gTiles.selectAll('image').remove();
        else drawTiles();
        return api;
      },
      setActive(name) { state.active = name || null; drawDistricts(); return api; },
      setLabelFeatures(flag) { state.labelFeatures = flag; applyScale(); return api; },
      setPoints(points, colorFn) {
        state.points = points || [];
        if (colorFn) state.pointColor = colorFn;
        drawPoints();
        return api;
      },
      setCells(cells) { state.cells = cells || []; drawCells(); return api; },
      setClusters(clusters) { state.clusters = clusters || []; drawClusters(); return api; },
      zoomBy(factor) {
        svg.transition().duration(260).call(zoom.scaleBy, factor);
      },
      reset() {
        svg.transition().duration(320).call(zoom.transform, d3.zoomIdentity);
      },
      resize() {
        const bbox = state.bbox;
        measure();
        if (bbox) fit(bbox);
        if (selected) locate(selected);
      },
      projection() { return state.projection; },
      getLayer() { return state.layer; }
    };

    measure();
    if (opts.bbox) fit(opts.bbox);

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => api.resize(), 160);
    });

    return api;
  };
})(window.POI);
