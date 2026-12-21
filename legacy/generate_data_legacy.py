#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""清洗上海 POI CSV，并产出供 D3 使用的聚合数据与 GeoJSON。"""
import csv, json, math, os, re, sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / 'data/raw'
OUT = ROOT / 'data/processed'
BOUNDS = (120.80, 122.00, 30.60, 31.90)
DISTRICTS = {'黄浦区':20.46,'徐汇区':54.93,'长宁区':38.30,'静安区':36.88,'普陀区':55.53,'虹口区':23.48,'杨浦区':60.61,'闵行区':372.56,'宝山区':270.99,'嘉定区':464.20,'浦东新区':1210.41,'金山区':586.05,'松江区':605.64,'青浦区':670.14,'奉贤区':687.39,'崇明区':1413.00}
ALIASES={'南汇区':'浦东新区','卢湾区':'黄浦区','闸北区':'静安区','崇明县':'崇明区'}

def norm(s): return re.sub(r'\s+', '', str(s or '').strip())
def get(r,*keys):
    for k in keys:
        v=r.get(k)
        if v is not None and str(v).strip(): return str(v).strip()
    return ''
def read_rows(path):
    with path.open(encoding='utf-8-sig', newline='') as f:
        sample=f.read(4096); f.seek(0)
        try: dialect=csv.Sniffer().sniff(sample, delimiters=',\t;|')
        except csv.Error: dialect=csv.excel
        yield from csv.DictReader(f, dialect=dialect)

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    candidates=[RAW/'sh_poi_cleaned.csv', RAW/'amap_poi_result.csv']
    source=next((p for p in candidates if p.exists()),None)
    if not source: raise SystemExit(f'未找到输入 CSV: {RAW}')
    rows=[]; seen=set(); stats=Counter()
    for i,r in enumerate(read_rows(source),1):
        stats['input']+=1
        try:
            lon=float(get(r,'map_lon','rec_lon','lon_gcj02','lon')); lat=float(get(r,'map_lat','rec_lat','lat_gcj02','lat'))
        except ValueError: stats['bad_coordinate']+=1; continue
        if not (BOUNDS[0]<=lon<=BOUNDS[1] and BOUNDS[2]<=lat<=BOUNDS[3]): stats['out_of_bounds']+=1; continue
        pid=get(r,'poi_id','id') or f'row-{i}'
        if pid in seen: stats['duplicate']+=1; continue
        seen.add(pid)
        district=norm(get(r,'district'))
        if district and not district.endswith(('区','县')): district += '区'
        district=ALIASES.get(district,district)
        if district not in DISTRICTS: stats['unknown_district']+=1; continue
        cat=norm(get(r,'category_l1','type1','c1')) or '其他'
        name=get(r,'name') or '未命名设施'
        rows.append({'id':pid,'name':name,'category':cat,'subcategory':get(r,'category_l2','type2','c2') or '未分类','district':district,'township':get(r,'township','town'),'lon':lon,'lat':lat,'address':get(r,'address'),'telephone':get(r,'telephone','tel')})
    if not rows: raise SystemExit('没有通过校验的 POI 记录，请检查 CSV 字段或坐标系。')
    cats=Counter(x['category'] for x in rows); dcounts=Counter(x['district'] for x in rows)
    # 0.01° 格网约为 1 km，供地图密度层使用
    cells=defaultdict(int)
    for x in rows: cells[(round(x['lon']*100)/100,round(x['lat']*100)/100,x['district'])]+=1
    features=[]
    with (ROOT/'assets/shanghai.json').open(encoding='utf-8') as f: boundary=json.load(f)
    for f in boundary.get('features',[]):
        name=f.get('properties',{}).get('name',''); f['properties']['poi_count']=dcounts.get(name,0); f['properties']['area_km2']=DISTRICTS.get(name,0)
    for (lon,lat,d),n in cells.items(): features.append({'type':'Feature','geometry':{'type':'Point','coordinates':[lon,lat]},'properties':{'count':n,'district':d}})
    with (OUT/'poi_cleaned.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)
    payload={'meta':{'source':source.name,'records':len(rows),'coordinate_system':'GCJ-02','grid_degrees':0.01},'categories':[{'name':k,'count':v} for k,v in cats.most_common()],'districts':[{'name':d,'count':dcounts[d],'area':DISTRICTS[d],'density':round(dcounts[d]/DISTRICTS[d],2),'categories':dict(Counter(x['category'] for x in rows if x['district']==d))} for d in DISTRICTS],'subcategories':{c:[{'name':k,'count':v} for k,v in Counter(x['subcategory'] for x in rows if x['category']==c).most_common(20)] for c in cats},'grid':features,'points':rows}
    (OUT/'poi_dashboard.json').write_text(json.dumps(payload,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
    boundary['features']=[f for f in boundary.get('features',[]) if f.get('properties',{}).get('name') in DISTRICTS]
    (OUT/'shanghai_districts.geojson').write_text(json.dumps(boundary,ensure_ascii=False),encoding='utf-8')
    stats.update({'output':len(rows),'categories':len(cats),'districts':len(dcounts),'grid_cells':len(cells)})
    (OUT/'cleaning_report.json').write_text(json.dumps({'source':source.name,'counts':dict(stats)},ensure_ascii=False,indent=2),encoding='utf-8')
    print(f"清洗完成：{len(rows):,} 条 POI，{len(cats)} 类，{len(dcounts)} 个区；输出 {OUT}")
if __name__=='__main__': main()
