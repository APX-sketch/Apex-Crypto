// VISUAL SIMULATION ONLY. These levels are not executable orders or real liquidity.
// This module never reads or writes wallets, private orders, fills, or volume statistics.
function noise(frame,level,side){let h=(frame^Math.imul(level+1,0x9e3779b1)^Math.imul(side+1,0x85ebca6b))>>>0;h^=h>>>16;h=Math.imul(h,0x7feb352d);h^=h>>>15;h=Math.imul(h,0x846ca68b);h^=h>>>16;return (h>>>0)/4294967296;}
export function simulatedApxDepth(config,{now=Date.now(),limit=20}={}){
 const price=Number(config?.price),asOf=Number(config?.asOf),enabled=config?.enabled!==false;
 const healthy=enabled&&price>0&&Number.isFinite(price)&&asOf>0&&now-asOf<=30000;
 const result={symbol:'APXUSDT',simulated:true,executable:false,source:'visual-simulation',label:'دفتر محاكاة — الأسعار والكميات وهمية وليست أوامر حقيقية',asOf:now,priceAsOf:asOf,referencePrice:price||0,stale:!healthy,bids:[],asks:[]};
 if(!healthy)return result;
 const n=Math.min(40,Math.max(5,Math.floor(Number(limit)||20))),frame=Math.floor(now/1000);
 const tick=0.000001,p=price/tick;if(p<2)return {...result,stale:true};
 const spread=Math.max(1,Math.round(p*(0.00025+noise(frame,0,2)*0.00025))),gap=Math.max(1,Math.round(p*0.00035));
 let bestBid=Math.floor(p-spread/2),bestAsk=Math.ceil(p+spread/2);
 // Strictly positive, uncrossed levels; quantities are modeled, never reported as trades.
 bestBid=Math.max(1,bestBid);bestAsk=Math.max(bestBid+1,bestAsk);
 for(let i=0;i<n;i++){
  const bidUnits=bestBid-i*gap,askUnits=bestAsk+i*gap;
  const shape=1+Math.sqrt(i+1)*0.32;
  const bidQ=((120+noise(frame,i,0)*1800)*shape).toFixed(4),askQ=((120+noise(frame,i,1)*1800)*shape).toFixed(4);
  if(bidUnits>0)result.bids.push([(bidUnits*tick).toFixed(6),bidQ]);
  result.asks.push([(askUnits*tick).toFixed(6),askQ]);
 }
 return result;
}
