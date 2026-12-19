global.Engine=require('./engine.js');const S=require('./sample.js');const A=require('assert');
(async()=>{
 const show=p=>{const x=Engine.explain(p);console.log(' ',x.head,'|',x.line,'|',x.side,'|',p.considered.map(c=>`${c.name} ${Engine.mins(c.r.live)}/${Engine.mins(c.r.normal)}`).join(', '),'| busy left',p.left,'pins',Engine.pins(p).length)};
 for(const sc of ['jam','mains','clear','all']) for(const side of [true,false]){S.setScene(sc);let n=0;const p=await Engine.plan(S.from,S.to,{side},{route:o=>{n++;return S.route(o)}});console.log(sc,'side',side,'calls',n);show(p);}
 // Rule edges with hand-made routes
 const mk=(live,norm,hwy,off=0,jam=0)=>({summary:{travelTimeInSeconds:live*60,noTrafficTravelTimeInSeconds:norm*60,liveTrafficIncidentsTravelTimeInSeconds:live*60},legs:[{points:[...Array(60)].map((_,i)=>({latitude:43.7-i*.002,longitude:-79.4+off*Math.sin(i/59*Math.PI)}))}],sections:[...(hwy?[{sectionType:'MOTORWAY',startPointIndex:5,endPointIndex:40}]:[]),...(jam?[{sectionType:'TRAFFIC',startPointIndex:45,endPointIndex:50,delayInSeconds:jam}]:[])]});
 const run=(h,b,st={},side)=>{const calls=[];return Engine.plan([43.7,-79.4],[43.582,-79.4],{side:false,...st},{route:async o=>{calls.push(o);if(o.body?.avoidAreas&&side)return[side];if(o.avoid.includes('motorways')){if(b instanceof Error)throw b;return[b]}return[h]}}).then(p=>({p,calls}))};
 let r=await run(mk(30,20,1),mk(22,20,0,.03));A.equal(r.p.why,'highway-ok');A.equal(r.calls.length,2);            // exactly 10 late: stay
 r=await run(mk(31,20,1),mk(28,20,0,.03));A.equal(r.p.why,'back-roads');                                              // 11 late, back faster
 r=await run(mk(31,20,1),mk(33,20,0,.03));A.equal(r.p.why,'back-no-better');A(Engine.isHwy(r.p.pick));              // back roads jammed too
 r=await run(mk(31,20,1),mk(31,20,0,.03));A.equal(r.p.why,'back-no-better');
 r=await run(mk(26,20,1),mk(22,20,0,.03),{slowMin:5});A.equal(r.p.why,'back-roads');
 r=await run(mk(31,20,1),new Error('down'));A.equal(r.p.why,'back-no-better');
 r=await run(mk(25,20,1,0,200),null,{side:true},mk(27,24,1,.02));A(r.p.sideUsed);A.equal(r.calls.at(-1).body.avoidAreas.rectangles.length>0,true);
 r=await run(mk(25,20,1,0,200),null,{side:true},mk(29,24,1,.02));A(!r.p.sideUsed);                                  // over the 3 min limit
 r=await run(mk(25,20,1,0,200),null,{side:true},mk(26,24,0,.02));A(!r.p.sideUsed);                                  // must not throw away the highway
 r=await run(mk(31,20,1),mk(28,20,0,.03),{spots:[{lat:43.65,lon:-79.4},{lat:43.7,lon:-79.4}]});A.equal(r.calls[0].body.avoidAreas.rectangles.length,1);
 for(const c of r.calls)A((c.body?.avoidAreas?.rectangles.length||0)<=10);
 r=await run(mk(31,20,1),mk(28,20,0,.03));const u=new URL(Engine.googleUrl(r.p));A(!u.searchParams.has('origin'));A(u.searchParams.get('waypoints').split('|').length<=6);
 const t0=new Date(2026,11,18,8).getTime(),pts=[...Array(61)].map((_,i)=>({t:t0+i*1000,la:43.7+i*10/111195,lo:-79.4,s:36,h:0,d:1}));const sm=Engine.summarize(pts);A(Math.abs(sm.kmh-36)<.5);A(Math.abs(sm.km-.6)<.01);
 console.log('all rule checks pass');
})().catch(e=>{console.error(e);process.exit(1)});
