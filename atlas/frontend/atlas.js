'use strict';
const $ = id => document.getElementById(id);
const fmt = d3.format(',');
const ui = id => d3.select($(id));
const svg = ui('map'), ctx = $('dots').getContext('2d');
const heat='热力图', areas='热门商圈', dots='设施点位';
const keys={cat:'设施类型',dist:'行政区',area:'商圈',sub:'细分类别',name:'设施列表'};
let all, geo, points, groups, trail=[], tab='cat', mode=heat, scope={}, w,h,proj,xy,tree;
let t=d3.zoomIdentity, focused=null;
const zoom=d3.zoom().scaleExtent([1,70]).on('zoom',e=>{
  t=e.transform;
  ui('world').attr('transform',t);
  $('hint').hidden=true;
  if(mode===dots) drawDots();
  labels();
}).on('end',()=>{if(mode===heat) drawHeat()});
function controls(id,items,current,fn){
  ui(id).selectAll('button').data(items).join('button')
    .text(k=>keys[k]||k).attr('aria-pressed',k=>k===current)
    .classed('selected',k=>k===current).on('click',(_,k)=>fn(k));
}
function enter(key,value,label=value){
  if(scope[key]===value){setMode(dots);return}
  const next={...scope,[key]:value};
  if(key==='area') next.dist=value.split('|')[0];
  if(!all.some(p=>matches(p,next)))return;
  trail.push({scope,tab,mode,label});
  scope=next;
  tab=key==='cat'?'sub':key==='sub'?'name':next.cat?'name':'cat';
  if(key==='area'||key==='sub')mode=dots;
  focused=null;
  render();
}
function back(depth){
  while(trail.length>depth)({scope,tab,mode}=trail.pop());
  focused=null;
  render();
}
function matches(p,s){return Object.keys(s).every(k=>s[k]===p[k])}
function render(){
  points=all.filter(p=>matches(p,scope));
  groups=rank('area');
  $('title').textContent=trail.at(-1)?.label||'上海市';
  $('back').hidden=!trail.length;
  const crumbs=ui('crumbs').html('');
  if(!trail.length)crumbs.text('全市总览　/　OVERVIEW');
  else ['上海市',...trail.slice(0,-1).map(r=>r.label)].forEach((name,i)=>{
    crumbs.append('button').text(name+'  ›').on('click',()=>back(i));
  });
  ui('summary').html('').append('strong').text(fmt(points.length));
  ui('summary').append('span').text('个设施　·　'+(scope.dist?d3.group(points,p=>p.cat).size+' 类设施':d3.group(points,p=>p.dist).size+' 个行政区'));
  ui('land').selectAll('path').attr('class',f=>!scope.dist?'':scope.dist===f.properties.name?'active':'muted');
  showList(); fit(); setMode(mode);
}
function rank(k){
  return d3.rollups(points.filter(p=>p[k]),v=>{
    const x=d3.mean(v,p=>p.lon),y=d3.mean(v,p=>p.lat);
    return {count:v.length,anchor:d3.least(v,p=>(p.lon-x)**2+(p.lat-y)**2)};
  },p=>p[k]).map(([value,r])=>({...r,value,label:k==='area'?r.anchor.business:value})).sort((a,b)=>b.count-a.count);
}
function showList(){
  const available=[scope.cat?'sub':'cat','dist', 'area','name'].filter(k=>!scope[k]);
  if(!trail.length)available.pop();
  if(!available.includes(tab))tab=available[0];
  controls('tabs',available,tab,k=>{tab=k;showList()});
  const list=ui('rows').html('');
  $('rows').scrollTop=0;
  $('note').textContent='按区和类别采样，数量仅反映本次收录的设施。';
  if(tab==='name'){
    $('caption').textContent='点击设施，在地图上定位';
    function more(){
      const start=list.selectAll('.item').size();
      list.selectAll('.more').remove();
      points.slice(start,start+60).forEach(p=>item(list,p));
      if(start+60<points.length)list.append('button').attr('class','more').text('加载更多 ↓').on('click',more);
    }
    more();return;
  }
  const rows=tab==='area'?groups:rank(tab);
  $('caption').textContent=rows.length?'共 '+rows.length+' 项　·　按设施数量排序，点击查看详情':'当前范围内没有商圈标注';
  if(tab==='area')$('note').textContent='按区统计有商圈标注的 '+fmt(d3.sum(rows,d=>d.count))+' 条记录。数量不代表客流量。';
  if(tab==='sub'){
    $('caption').textContent='细分类别占比 · 点击色块或下方条形查看设施';
    const chart=list.append('svg').attr('viewBox','-144 -81 288 162').attr('class','donut');
    const arc=d3.arc().innerRadius(51).outerRadius(76).cornerRadius(2);
    const slices=d3.pie().sort(null).value(r=>r.count).padAngle(.009)(rows);
    const label=chart.append('text').attr('text-anchor','middle').attr('y',-5);
    const number=chart.append('text').attr('text-anchor','middle').attr('y',18).attr('font-size',18);
    function describe(r){
      label.text(r.label.length>7?r.label.slice(0,6)+'…':r.label);
      number.text(d3.format('.1%')(r.count/points.length));
    }
    describe(rows[0]);
    chart.selectAll('path').data(slices).join('path').attr('d',arc)
      .attr('fill',(_,i)=>d3.schemeTableau10[(i+3)%10])
      .on('mouseenter',(_,d)=>describe(d.data)).on('mouseleave',()=>describe(rows[0]))
      .on('click',(_,d)=>enter('sub',d.data.value))
      .append('title').text(d=>d.data.label+' · '+d.data.count);
  }
  const scale=d3.scaleLinear([0,rows[0]?.count||1],[0,100]);
  const b=list.selectAll('button').data(rows).join('button').attr('class','rank')
    .on('click',(_,r)=>enter(tab,r.value,r.label));
  b.append('em').text((_,i)=>String(i+1).padStart(2,'0'));
  b.append('b').text(r=>r.label+(tab==='area'&&!scope.dist?' · '+r.anchor.dist:''));
  b.append('span').text(r=>fmt(r.count)+'　›');
  const bars=b.append('svg').attr('aria-hidden',true);
  bars.append('rect').attr('width','100%').attr('height',5).attr('rx',2.5).attr('fill','#233e51');
  bars.append('rect').attr('height',5).attr('rx',2.5).attr('width',r=>Math.max(.6,scale(r.count))+'%')
    .attr('fill',(_,i)=>tab==='sub'?d3.schemeTableau10[(i+3)%10]:d3.interpolateRgb('#60e4c8','#578aca')(Math.min(i/9,1)));
}
function fit(){
  w=$('viewport').clientWidth; h=$('viewport').clientHeight;
  const pad=Math.min(w*.08,52);
  proj=d3.geoMercator().fitExtent([[pad,38],[w-pad,h-85]],geo);
  const path=d3.geoPath(proj);
  ui('land').selectAll('path').attr('d',path);
  ui('borders').selectAll('path').attr('d',path);
  xy=points.map(p=>proj([p.lon,p.lat]));
  tree=d3.Delaunay.from(xy);
  const ratio=Math.min(devicePixelRatio,2);
  $('dots').width=w*ratio;$('dots').height=h*ratio;ctx.setTransform(ratio,0,0,ratio,0,0);
  let target=d3.zoomIdentity;
  if(scope.dist||scope.area){
    const [[x0,y0],[x1,y1]]=scope.area?
      [d3.min,d3.max].map(fn=>[fn(xy,v=>v[0]),fn(xy,v=>v[1])]):
      path.bounds(geo.features.find(f=>f.properties.name===scope.dist));
    const k=Math.max(1,Math.min(58,(w-86)/(x1-x0),(h-180)/(y1-y0)));
    target=target.translate(w/2,h/2-12).scale(k).translate(-(x0+x1)/2,-(y0+y1)/2);
  }
  svg.call(zoom.transform,target);
}
function screen(p){return t.apply(proj([p.lon,p.lat]))}
function drawHeat(){
  const pixels=xy.map(v=>t.apply(v)).filter(([x,y])=>x>-50&&x<w+50&&y>-50&&y<h+50);
  const field=d3.contourDensity().size([w,h]).bandwidth(10).cellSize(2).contours(pixels);
  const colors=['#187987','#209c9d','#4bd9bd','#ade697','#ffe471','#ffa444','#ff653c','#f43759','#ffecaa'];
  ui('heat').attr('transform','translate('+t.invert([0,0])+') scale('+1/t.k+')')
    .selectAll('path').data(pixels.length?colors.slice(0,8):[]).join('path')
    .attr('fill',d=>d).attr('opacity',(_,i)=>i<2?.42:.8)
    .attr('d',(_,i)=>d3.geoPath()(field(field.max*((i+1)/9)**2.75)));
}
function drawDots(){
  ctx.clearRect(0,0,w,h);
  ctx.fillStyle='#60f1d6ad';
  xy.forEach(v=>{
    const [x,y]=t.apply(v);
    if(x<0||x>w||y<0||y>h)return;
    ctx.beginPath();ctx.arc(x,y,Math.min(4,1.6+t.k*.13),0,Math.PI*2);ctx.fill();
  });
  if(focused){
    const [x,y]=screen(focused);
    ctx.beginPath();ctx.arc(x,y,8,0,Math.PI*2);ctx.fillStyle='#ff843d';ctx.fill();ctx.strokeStyle='white';ctx.lineWidth=2;ctx.stroke();
  }
}
function labels(){
  if(!proj)return;
  const marks=[];
  const items=mode===areas?groups:geo.features.map(f=>({label:f.properties.name,center:f.properties.centroid||f.properties.center}))
    .filter(d=>!scope.dist||d.label===scope.dist);
  for(const d of items){
    const [x,y]=d.center?t.apply(proj(d.center)):screen(d.anchor);
    if(!d.center && ((x<210 && y<70)||y>h-92))continue;
    const text=d.center?d.label:d.label.replace('中国(上海)自由贸易试验区临港新片区','临港新片区')+' · '+d.count;
    const half=text.length*6+6;
    if(x<half||x>w-half||y<22||y>h-50||marks.some(m=>Math.abs(m.x-x)<m.half+half&&Math.abs(m.y-y)<(d.center?21:30)))continue;
    marks.push({d,x,y,text,half});
  }
  const rows=ui('labels').selectAll('g').data(marks).join(enter=>{
    const g=enter.append('g');g.append('rect').attr('rx',8);g.append('text').attr('text-anchor','middle').attr('y',5);return g;
  }).attr('transform',r=>'translate('+r.x+','+r.y+')').style('cursor','pointer')
    .on('click',(_,r)=>mode===areas?enter('area',r.d.value,r.d.label):district(r.d.label));
  rows.select('rect').attr('x',r=>-r.half).attr('width',r=>2*r.half).attr('y',-13).attr('height',26)
    .attr('fill',mode===areas?'#0c2337':'transparent').attr('stroke',mode===areas?'#53dac2':'none');
  rows.select('text').text(r=>r.text);
}
function district(name){
  if(scope.dist || !points.some(p=>p.dist===name))return;
  enter('dist',name);
}
function setMode(m){
  mode=m;
  controls('modes',[heat,areas,dots],mode,setMode);
  $('hint').hidden=true;
  ui('heat').style('display',mode===heat?null:'none');
  $('dots').hidden=mode!==dots;
  if(mode===heat)drawHeat();
  if(mode===dots)drawDots();
  labels();
  $('legend').innerHTML=mode===heat?'当前视野的相对密度<br>稀疏 <i></i> 密集':mode===areas?
    (groups.length?'商圈名 · 设施数　点击查看':'暂无商圈标注'):'<span style="color:#59e3ce">●</span> 设施点位　悬停查看名称';
}
function hint(x,y,text){
  const box=$('hint');box.hidden=false;box.textContent=text;
  box.style.left=Math.max(6,Math.min(w-box.offsetWidth-6,x+14))+'px';
  box.style.top=Math.max(6,Math.min(h-box.offsetHeight-6,y+12))+'px';
}
function item(list,p){
  const b=list.append('button').attr('class','item').text(p.name).on('click',()=>{
    $('query').value='';ui('results').html('');
    if(!points.includes(p)) back(0);
    focused=p;setMode(dots);
    if(innerWidth<=760)window.scrollTo(0,0);
    const [x,y]=proj([p.lon,p.lat]);
    svg.call(zoom.transform,d3.zoomIdentity.translate(w/2,h/2).scale(48).translate(-x,-y));
    hint(w/2,h/2,p.name+'\n'+p.dist+' · '+p.sub+'\n'+p.addr);
  });
  b.append('span').text(p.dist+' · '+(p.addr||p.sub));
}
async function init(){
  const [data,bounds]=await Promise.all(['viz_data','shanghai_bounds'].map(n=>d3.json('../data/processed/'+n+'.json')));
  geo=bounds;
  all=data.points.map(([lon,lat,c,d,s,name,addr,business])=>{
    const dist=data.districts[d].name;
    return {lon,lat,cat:data.categories[c].name,dist,sub:data.subs[s].name,name,addr,business,area:business?dist+'|'+business:''};
  });
  // D3 的球面投影要求外圈按顺时针排列。
  geo.features.forEach(f=>{
    const polys=f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates;
    polys.forEach(rings=>{if(d3.geoArea({type:'Polygon',coordinates:rings})>2*Math.PI)rings.forEach(r=>r.reverse())});
  });
  ui('land').selectAll('path').data(geo.features).join('path').on('click',(_,f)=>district(f.properties.name));
  ui('borders').selectAll('path').data(geo.features).join('path');
  svg.call(zoom).on('mousemove',e=>{
    const [x,y]=d3.pointer(e,svg.node());
    if(mode===dots){
      const i=tree.find(...t.invert([x,y])),[a,b]=t.apply(xy[i]),p=points[i];
      if(Math.hypot(a-x,b-y)<10){hint(x,y,p.name+'\n'+p.sub+' · '+p.addr);return}
    }
    $('hint').hidden=true;
  }).on('mouseleave',()=>{$('hint').hidden=true});
  $('back').onclick=()=>back(trail.length-1);
  $('reset').onclick=()=>{trail=[];scope={};tab='cat';mode=heat;focused=null;render()};
  $('fit').onclick=()=>{focused=null;fit()};
  $('plus').onclick=()=>svg.call(zoom.scaleBy,1.6);
  $('minus').onclick=()=>svg.call(zoom.scaleBy,1/1.6);
  $('query').oninput=e=>{
    const q=e.target.value.trim().toLowerCase(),list=ui('results').html('');
    if(!q)return;
    const score=p=>p.name.toLowerCase()===q?0:p.name.toLowerCase().startsWith(q)?1:p.name.toLowerCase().includes(q)?2:3;
    const found=all.filter(p=>(p.name+' '+p.addr).toLowerCase().includes(q))
      .sort((a,b)=>score(a)-score(b)).slice(0,12);
    found.forEach(p=>item(list,p));
    if(!found.length)list.append('div').attr('class','item').text('没有匹配的设施');
  };
  document.addEventListener('click',e=>{if(!e.target.closest('.search'))ui('results').html('')});
  $('query').onkeydown=e=>{if(e.key==='Escape')ui('results').html('');if(e.key==='Enter')$('results').querySelector('button')?.click()};
  render();
  new ResizeObserver(()=>{if(w!==$('viewport').clientWidth||h!==$('viewport').clientHeight)fit()}).observe($('viewport'));
}
init().catch(e=>{console.error(e);$('summary').textContent='数据加载失败，请运行 ./run.sh all 后刷新'});
