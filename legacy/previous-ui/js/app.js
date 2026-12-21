/* ============================================================
   应用入口：状态、地址栏同步、开合工作台
   scope = { district, category, sub }
   三个维度可以任意组合，深度决定界面停在第几层
   ============================================================ */
(function (POI) {
  'use strict';

  const app = {
    scope: null,
    open(scope, opts) {
      const next = normalize(scope || {});
      if (!next) return close();
      app.scope = next;

      const stage = d3.select('#stage').classed('open', true).attr('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
      POI.detail.render(next);

      if (!opts || !opts.silent) {
        history.pushState(next, '', toHash(next));
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
      stage.node().scrollTop = 0;
    },
    close() {
      return close();
    }
  };

  function normalize(scope) {
    const next = {
      district: scope.district || null,
      category: scope.category != null ? scope.category : null,
      sub: scope.sub != null ? scope.sub : null
    };
    if (next.sub != null) {
      const sub = POI.store.subs[next.sub];
      if (!sub) next.sub = null;
      else next.category = sub.ci;
    }
    if (!next.district && next.category == null && next.sub == null) return null;
    return next;
  }

  function close() {
    app.scope = null;
    d3.select('#stage').classed('open', false).attr('aria-hidden', 'true');
    document.body.style.overflow = '';
    if (location.hash) history.pushState(null, '', location.pathname + location.search);
  }

  function toHash(scope) {
    const parts = [];
    if (scope.district) parts.push('d=' + encodeURIComponent(scope.district));
    if (scope.category != null) parts.push('c=' + encodeURIComponent(POI.catName(scope.category)));
    if (scope.sub != null) parts.push('s=' + encodeURIComponent(POI.store.subs[scope.sub].name));
    return '#/' + parts.join('&');
  }

  function fromHash() {
    if (!location.hash || location.hash.length < 3) return null;
    const params = new URLSearchParams(location.hash.slice(2).replace(/&/g, '&'));
    const district = params.get('d');
    const catName = params.get('c');
    const subName = params.get('s');

    const category = catName
      ? POI.store.categories.findIndex(c => c.name === catName)
      : null;
    let sub = null;
    if (subName) {
      const idx = POI.store.subs.findIndex(s => s.name === subName && (category == null || s.ci === category));
      sub = idx >= 0 ? idx : null;
    }
    return normalize({
      district: district || null,
      category: category != null && category >= 0 ? category : null,
      sub
    });
  }

  function bind() {
    d3.select('#stage-close').on('click', () => {
      close();
      history.pushState(null, '', location.pathname + location.search);
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && app.scope) {
        close();
        history.pushState(null, '', location.pathname + location.search);
      }
    });

    window.addEventListener('popstate', () => {
      const scope = fromHash();
      if (scope) app.open(scope, { silent: true });
      else close();
    });
  }

  POI.app = app;

  POI.load().then(() => {
    POI.overview.init();
    POI.detail.init();
    bind();
    const initial = fromHash();
    if (initial) app.open(initial, { silent: true });
  }).catch(err => {
    console.error(err);
    d3.select('#meta-source').text('数据加载失败：请先运行 ./run.sh 生成 data/processed/viz_data.json');
  });
})(window.POI);
