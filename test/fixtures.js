const C=(o,c,w=0.6)=>({open:o,close:c,high:Math.max(o,c)+w,low:Math.min(o,c)-w,volume:0});
function walk(pts,per,rnd){ // piecewise linear closes through pts, per candles per leg
  const out=[];let p=pts[0];
  for(let i=1;i<pts.length;i++){for(let k=1;k<=per[i-1];k++){const n=pts[i-1]+(pts[i]-pts[i-1])*k/per[i-1];out.push(C(p,n,0.5+rnd()*1.5));p=n;}}
  return out;}
let seed=7;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
function h4(){seed=7; // bullish HH/HL, last swing low 1995, price in discount
  return walk([1900,1960,1935,1990,1960,2030,1995,2006],[6,4,6,4,6,5,3],rnd);}
function h1(){seed=11;
  const out=[];let p=2010;
  for(let i=0;i<176;i++){const t=2010+6*Math.sin(i*Math.PI/8+0.3)+rnd()*0.4;out.push(C(p,t,0.4+rnd()*0.8));p=t;}
  // equal lows around 2004; sweep candle
  out.push(C(2006,2005.2,0.5)); out[out.length-1].low=2003.0; // 176 sweep, bearish
  out.push(C(2005,2023,0.6)); // 177 displacement
  out.push(C(2020,2018,0.4)); out[out.length-1].low=2008; // 178 gap candle
  out.push(C(2018,2014,0.5));out.push(C(2014,2011,0.5));out.push(C(2011,2009,0.5));out.push(C(2009,2008,0.5));
  out.push(C(2008,2008,0.5)); // forming
  return out;}
function m15(){seed=13;
  const out=[];let p=2009;
  for(let i=0;i<283;i++){const t=(i>262?2007.6:2010)+(i>262?0.6:3)*Math.sin(i*Math.PI/6+0.3)+rnd()*0.2;out.push(C(p,t,0.2+rnd()*0.4));p=t;}
  // retrace into OB 2001-2006, rejection, then BOS
  const tail=[[2009,2007.5],[2007.5,2006.5],[2006.5,2005.8],[2005.8,2005.2,],];
  for(const [o,c] of tail){out.push(C(o,c,0.3));}
  const rej=C(2005.2,2006.2,0.2);rej.low=2003.4;out.push(rej);
  out.push(C(2006.2,2008.5,0.3));out.push(C(2008.5,2009.6,0.3));out.push(C(2009.6,2009.2,0.3));
  out.push(C(2009.2,2009,0.3));out.push(C(2009,2009.1,0.3)); // forming
  return out;}
const M=4000;const mir=a=>a.map(c=>({open:M-c.open,close:M-c.close,high:M-c.low,low:M-c.high,volume:0}));
function h4zone(){seed=7;return walk([1900,1960,1935,1990,1960,2030,2001,2001.6,2001.1,2001.7,2001.2,2001.5,2050,2004],[6,4,6,4,6,4,1,1,1,1,1,6,4],rnd);}
function h4rev(){seed=7;return walk([2120,2060,2090,2030,2060,2001,2001.6,2001.1,2001.7,2001.2,2001.5,2050,2004],[6,4,6,4,6,1,1,1,1,1,6,4],rnd);}
module.exports={h4rev,walk,h4zone,h4,h1,m15,mir,C};
// ---- momentum (no sweep) fixtures ----
function mh4(){seed=21;return walk([1900,1940,1930,1975,1965,2010,2000,2045,2035,2085],[5,4,5,4,5,4,5,4,6],rnd);}
function mh1(){seed=22;const out=[];let p=2010;
  for(let i=0;i<150;i++){const t=2010+i*0.5+1.6*Math.sin(i*Math.PI/7+0.4)+rnd()*0.5;out.push(C(p,t,0.25+rnd()*0.35));p=t;}
  const last=out.at(-1).close;
  const ob=C(last,last-1.2,0.3);ob.high=last+0.3;ob.low=last-1.7;out.push(ob);            // k-1 bearish, the order block
  const o=ob.close;out.push(C(o,o+10,0.4));                                                    // k impulse
  const top=o+10;for(let i=0;i<7;i++)out.push(C(top-i*1.186,top-(i+1)*1.186,0.2));
  out.push(C(top-8.3,top-8.3,0.2));return out;}
// Same chart with a clear higher low just before the order block, so the structural stop is close.
function mh1Tight(){const h=mh1();const obI=h.length-10;const obLow=h[obI].low;
  for(const i of [obI-5,obI-4,obI-2,obI-1]){const c=h[i];c.low=Math.min(c.open,c.close)-0.1;}
  const nb=[obI-5,obI-4,obI-2,obI-1].map(i=>h[i].low);const sl=h[obI-3];sl.low=Math.min(...nb,obLow)-0.3;return h;}
function mobHigh(){const h=mh1();return h.at(-10).high;}
function mm15(base){seed=23;const out=[];let p=base+6;
  for(let i=0;i<280;i++){const t=base+6-Math.min(i,60)*0.04+0.8*Math.sin(i*Math.PI/6+0.3)+rnd()*0.1;out.push(C(p,t,0.15+rnd()*0.2));p=t;}
  const lo=base-1.9;// inside the OB top
  const tail=[[base+1.5,base+0.8],[base+0.8,base+0.1],[base+0.1,base-0.5]];for(const [o,c] of tail)out.push(C(o,c,0.15));
  const rj=C(base-0.5,base+0.3,0.1);rj.low=base-1.6;out.push(rj);out.push(C(base+0.3,base+0.7,0.15));out.push(C(base+0.7,base+0.9,0.15));out.push(C(base+0.9,base+0.7,0.15));out.push(C(base+0.7,base+0.8,0.15));
  return out;}
module.exports.mobHigh=mobHigh;module.exports.mh1Tight=mh1Tight;module.exports.mh4=mh4;module.exports.mh1=mh1;module.exports.mm15=mm15;
