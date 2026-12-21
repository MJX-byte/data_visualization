(function (POI) {
  'use strict';

  const normalize = s => (s || '').normalize('NFKC').toLowerCase().trim();
  POI.initSearch = function (map) {
    const root = document.getElementById('poi-search');
    const input = root.querySelector('input');
    const results = document.getElementById('matches');
    const hits = document.getElementById('hits');
    const card = document.getElementById('selection');
    const records = POI.store.points.map(p => {
      const district = POI.districtName(p.di);
      const sub = POI.store.subs[p.si].name;
      const type = POI.catName(p.ci);
      const fields = [p.name, p.addr, district, p.area, type, sub];
      return {p, district, sub, type, name:normalize(p.name), text:normalize(fields.join(' '))};
    });
    let matches = [], query = '', selected;
    function clearPin() {
      if (!selected) return;
      selected = null;
      card.hidden = true;
      map.locate(null);
    }
    function choose(row) {
      results.hidden = true;
      input.blur();
      selected = row;
      const {p,district,type,sub} = row;
      card.querySelector('strong').textContent = p.name;
      const lines = card.querySelectorAll('p');
      lines[0].textContent = [district,type,sub].join(' · ');
      lines[1].textContent = p.addr || '暂无地址';
      card.hidden = false;
      map.locate(p);
      card.parentNode.scrollIntoView({block:'center'});
    }
    function append(start) {
      hits.querySelector('.more')?.remove();
      matches.slice(start,start+20).forEach(row => {
        const btn = d3.select(hits).append('button').on('click',()=>choose(row));
        btn.append('strong').text(row.p.name);
        btn.append('span').text([row.district,row.sub,row.p.addr].filter(Boolean).join(' · '));
      });
      if (matches.length>start+20) {
        d3.select(hits).append('button').attr('class','more').text('显示更多结果 ↓')
          .on('click',()=>{append(start+20);hits.children[start+20].focus()});
      }
    }
    function find() {
      const q = normalize(input.value);
      results.hidden = !q;
      if (!q) {clearPin(); return;}
      if (q===query) return;
      query = q;
      const terms = q.split(/\s+/);
      const buckets = [[],[],[],[]];
      for (const row of records) {
        if (!terms.every(term=>row.text.includes(term))) continue;
        const rank = row.name===q ? 0 : row.name.startsWith(q) ? 1 : row.name.includes(q) ? 2 : 3;
        buckets[rank].push(row);
      }
      matches = buckets.flat();
      results.querySelector('p').textContent = matches.length
        ? '全市找到 '+POI.fmt(matches.length)+' 条 · 选择结果定位，回车定位首条'
        : '没有找到匹配的设施，请尝试更短的关键词';
      hits.replaceChildren();
      append(0);
      hits.scrollTop = 0;
    }
    input.disabled = root.querySelector('button').disabled = false;
    input.oninput = e => {if (!e.isComposing) find()};
    input.oncompositionend = input.onfocus = find;
    root.querySelector('form').onsubmit = e => {
      e.preventDefault();
      find();
      if (!normalize(input.value)) input.focus();
      else if (!e.submitter && matches.length) choose(matches[0]);
    };
    root.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key==='Escape') {e.preventDefault();results.hidden=true;input.blur();}
      if (e.key==='Enter' && e.target===input && normalize(input.value)) {
        e.preventDefault();find();if(matches.length)choose(matches[0]);
      }
      if (!results.hidden && ['ArrowDown','ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const next = e.key==='ArrowDown' ? (e.target===input?hits.firstElementChild:e.target.nextElementSibling)
          : e.target.previousElementSibling || input;
        next?.focus();
      }
    };
    document.addEventListener('click',e=>{if(!root.contains(e.target)) results.hidden=true});
    card.querySelector('button').onclick = clearPin;
    document.getElementById('zoom-reset').addEventListener('click',clearPin);
    document.getElementById('nearby').onclick = () =>
      POI.app.open({district:selected.district,category:selected.p.ci,sub:selected.p.si});
  };
})(window.POI);
