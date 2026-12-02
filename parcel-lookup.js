/* Sources: VWorld address search and continuous cadastral data; legal district
   codes from the National Standard Code Management System (see JSON metadata). */
(() => {
  "use strict";
  let districts;
  const geometrySource = "https://www.data.go.kr/data/15123899/openapi.do";
  const province = name => name.replace(/특별자치도$|특별자치시$|광역시$|특별시$/,"").replace(/^(경기|강원|제주)도$/,"$1")
    .replace(/^(전라|경상|충청)(남|북)도$/,(_,base,side)=>base[0]+side);

  function parse(address) {
    const match=String(address||"").normalize("NFKC").trim()
      .match(/^(.+?(?:동|리|읍|면|가))\s*(산\s*)?(\d{1,4})(?:\s*-\s*(\d{1,4}))?\s*(?:번지)?$/);
    if(!match || Number(match[3])===0)return null;
    const [,locality,mountain,main,sub]=match;
    const suffix=(mountain?"2":"1")+main.padStart(4,"0")+(sub||"0").padStart(4,"0");
    const lot=(mountain?"산 ":"")+String(Number(main))+(Number(sub)?"-"+Number(sub):"");
    return {suffix,lot,locality:locality.trim(),query:locality.trim()+" "+lot};
  }
  function matchesLocation(query,full) {
    const wanted=query.split(/\s+/).map(province), parts=full.split(/\s+/).map(province);
    if(wanted.at(-1)!==parts.at(-1))return false;
    let index=0;
    return wanted.every(word=>{
      const found=parts.indexOf(word,index);
      if(found<0)return false;
      index=found+1;
      return true;
    });
  }
  function directory() {
    if(!districts)districts=fetch(new URL("./parcel-districts.json",document.baseURI))
      .then(async r=>{if(!r.ok)throw new Error();return Object.entries((await r.json()).districts);})
      .catch(error=>{districts=null;throw error;});
    return districts;
  }
  function payload(raw) {
    const response=raw?.response;
    if(response?.status==="NOT_FOUND")return {};
    if(response?.status!=="OK")throw new Error("브이월드 조회를 완료하지 못했어요.");
    return response.result||{};
  }
  const pointInKorea=(lon,lat)=>Number.isFinite(lon)&&Number.isFinite(lat)&&lon>124&&lon<132.1&&lat>32.9&&lat<38.8;
  function horizontalCuts(rings,y){
    const cuts=[];
    for(const ring of rings)for(let i=1;i<ring.length;i++){
      const [x0,y0]=ring[i-1],[x1,y1]=ring[i];
      if((y0>y)!==(y1>y))cuts.push(x0+(y-y0)*(x1-x0)/(y1-y0));
    }
    return cuts.sort((a,b)=>a-b);
  }
  function contains(geometry,lon,lat){
    const polygons=geometry.type==="Polygon"?[geometry.coordinates]:geometry.coordinates;
    return polygons.some(rings=>horizontalCuts(rings,lat).filter(x=>x>lon).length%2===1);
  }
  function pointAndBounds(geom) {
    const polygons=geom?.type==="Polygon"?[geom.coordinates]:geom?.type==="MultiPolygon"?geom.coordinates:null;
    if(!polygons?.length)return null;
    let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity,width=0,point;
    for(const rings of polygons){
      if(!rings.length)return null;
      let minY=Infinity,maxY=-Infinity;
      for(const ring of rings){
        if(ring.length<4)return null;
        for(const [x,y] of ring){
          if(!pointInKorea(x,y))return null;
          left=Math.min(left,x);right=Math.max(right,x);bottom=Math.min(bottom,y);top=Math.max(top,y);
          minY=Math.min(minY,y);maxY=Math.max(maxY,y);
        }
      }
      // Choose a point strictly inside a polygon, including concave lots and holes.
      for(const fraction of [0.5,0.25,0.75]){
        const y=minY+fraction*(maxY-minY),cuts=horizontalCuts(rings,y);
        for(let i=1;i<cuts.length;i+=2){
          const span=cuts[i]-cuts[i-1];
          if(span>width){width=span;point={lon:(cuts[i]+cuts[i-1])/2,lat:y};}
        }
      }
    }
    return point?{...point,bounds:[[left,bottom],[right,top]],geometry:geom}:null;
  }
  async function search(parsed,signal){
    const broker=window.FieldVWorld;
    if(!broker?.request)return {items:[],notice:"브이월드 필지 검색을 연결하지 못했어요."};
    const [remote,dictionary]=await Promise.allSettled([
      broker.request("search",{query:parsed.query},signal).then(raw=>payload(raw).items||[]),
      directory()
    ]);
    signal?.throwIfAborted();
    const matches=dictionary.status==="fulfilled"
      ?dictionary.value.filter(([,locality])=>matchesLocation(parsed.locality,locality)):[];
    const byAddr=new Map();
    for(const item of remote.status==="fulfilled"?remote.value:[]){
      const address=item.address?.parcel,parts=parse(address);
      if(!parts || parts.suffix!==parsed.suffix || !matchesLocation(parsed.locality,parts.locality))continue;
      const lon=Number(item.point?.x),lat=Number(item.point?.y);
      if(!pointInKorea(lon,lat))continue;
      const prefix=matches.find(([,locality])=>matchesLocation(locality,parts.locality))?.[0];
      const rawId=String(item.id||"");
      const pnu=prefix?prefix+parts.suffix:/^\d{19}$/.test(rawId)&&rawId.endsWith(parts.suffix)?rawId:"";
      byAddr.set(parts.query,{parcel:true,address:parts.query,pnu,lat,lon,display:"브이월드 지번 주소"});
    }
    let notice=remote.status==="rejected"?"브이월드 주소 조회를 완료하지 못했어요.":"";
    if(remote.status==="rejected" && remote.reason?.message?.includes("지도 설정")){
      return {items:[],notice:remote.reason.message};
    }
    if(matches.length>30)notice+=" 시·군·구를 함께 입력하면 필지 후보를 좁힐 수 있어요.";
    else for(const [id,locality] of matches){
      const address=locality+" "+parsed.lot,pnu=id+parsed.suffix;
      if(![...byAddr.values()].some(row=>row.pnu===pnu))
        byAddr.set(address,{parcel:true,address,pnu,display:"선택하면 지적도에서 이 지번의 존재와 경계를 확인해요."});
    }
    return {items:[...byAddr.values()],notice:notice.trim()};
  }
  async function resolve(item,signal){
    const hasPoint=pointInKorea(item.lon,item.lat);
    let ground=null,pnu=item.pnu;
    try{
      const request=pnu?{pnu}:{lon:item.lon,lat:item.lat};
      const features=payload(await window.FieldVWorld.request("geometry",request,signal)).featureCollection?.features||[];
      const selected=parse(item.address);
      const feature=features.find(f=>{
        const id=String(f.properties?.pnu||"");
        if(pnu)return id===pnu;
        const address=parse(f.properties?.addr);
        return /^\d{19}$/.test(id)&&id.endsWith(selected.suffix)&&address?.suffix===selected.suffix&&matchesLocation(selected.locality,address.locality);
      });
      if(feature){ground=pointAndBounds(feature.geometry);pnu=String(feature.properties?.pnu||pnu);}
      if(!ground&&!hasPoint)throw new Error("이 지번의 필지 경계를 찾지 못했어요. 지번을 확인해 주세요.");
    }catch(error){
      signal?.throwIfAborted();
      if(!hasPoint)throw error;
    }
    return {...item,...ground,source:pnu?"https://www.eum.go.kr/web/ar/lu/luLandDet.jsp?mode=search&pnu="+pnu:geometrySource,
      method:"브이월드 필지 조회",precision:ground?"필지 내부 대표점":"지번 주소 대표점"};
  }
  window.FieldParcels={parse,search,resolve,contains};
})();
