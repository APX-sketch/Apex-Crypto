/* Apex Trading — إزالة أسهم/علامات الصفقات من الشارت + إزالة الشموع الثابتة (صفر حركة) */
(function(){
'use strict';
var LW=window.LightweightCharts;
if(!LW)return;
function isFlat(b){return b&&Number(b.high)===Number(b.low)&&Number(b.open)===Number(b.close);}
function cleanData(data){
  if(!Array.isArray(data)||data.length<3)return data;
  var out=[],skipped=0;
  for(var i=0;i<data.length;i++){
    var b=data[i];
    if(isFlat(b)){skipped++;continue;}
    out.push(b);
  }
  if(out.length<2||skipped===0)return data;
  return out;
}
function wrapSeries(s){
  if(!s||s.__apxTradingFix)return s;
  try{
    if(typeof s.setMarkers==='function'){s.setMarkers=function(){return this;};}
    if(typeof s.setData==='function'){
      var sd=s.setData;
      s.setData=function(data){return sd.call(this,cleanData(data));};
    }
    s.__apxTradingFix=true;
  }catch(_){}
  return s;
}
if(typeof LW.createSeriesMarkers==='function'){LW.createSeriesMarkers=function(){return {setMarkers:function(){},detach:function(){}};};}
if(typeof LW.createChart==='function'&&!LW.__apxTradingWrapped){
  var oc=LW.createChart;
  LW.createChart=function(){
    var chart=oc.apply(this,arguments);
    if(chart&&typeof chart.addCandlestickSeries==='function'&&!chart.__apxTradingWrapped){
      chart.__apxTradingWrapped=true;
      var ac=chart.addCandlestickSeries;
      chart.addCandlestickSeries=function(){return wrapSeries(ac.apply(this,arguments));};
    }
    return chart;
  };
  LW.__apxTradingWrapped=true;
}
})();
