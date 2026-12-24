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
function wrapChart(chart){
  try{
    if(chart&&typeof chart.addCandlestickSeries==='function'&&!chart.__apxTradingWrapped){
      chart.__apxTradingWrapped=true;
      var ac=chart.addCandlestickSeries;
      chart.addCandlestickSeries=function(){return wrapSeries(ac.apply(this,arguments));};
    }
  }catch(_){}
  return chart;
}
try{
  if(typeof LW.createChart==='function'&&!LW.__apxTradingWrapped){
    var oc=LW.createChart;
    var wrappedCreate=function(){
      var chart=oc.apply(this,arguments);
      return wrapChart(chart);
    };
    var done=false;
    try{LW.createChart=wrappedCreate;done=(LW.createChart===wrappedCreate);}catch(_){}
    if(!done){
      /* المكتبة مغلقة (Object.freeze) — نركّب نسخة وسيطة على window بدل التعديل المباشر */
      var shim={};
      try{for(var k in LW){shim[k]=LW[k];}}catch(_){}
      shim.createChart=wrappedCreate;
      if(typeof LW.createSeriesMarkers==='function'){
        shim.createSeriesMarkers=function(){return {setMarkers:function(){},detach:function(){}};};
      }
      try{Object.defineProperty(window,'LightweightCharts',{value:shim,writable:true,configurable:true});done=true;}catch(_){}
    }
    try{LW.__apxTradingWrapped=true;}catch(_){}
  }
}catch(_){}
})();
