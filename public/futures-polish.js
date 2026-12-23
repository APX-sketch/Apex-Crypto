/* Apex Futures — خط الأمر متقطع وأرفع، مميز عن خط السعر */
(function(){
'use strict';
var LW=window.LightweightCharts;
function styleLine(opts){
  opts=opts||{};
  try{
    var LS=(LW&&LW.LineStyle)||{};
    opts.lineStyle=(LS.Dashed!=null)?LS.Dashed:2;
    opts.lineWidth=1;
    if(opts.axisLabelVisible===undefined)opts.axisLabelVisible=true;
  }catch(_){}
  return opts;
}
function wrapSeries(s){
  if(!s||s.__apxOrderStyle)return s;
  try{
    if(typeof s.createPriceLine==='function'){
      var o=s.createPriceLine;
      s.createPriceLine=function(opts){return o.call(this,styleLine(opts));};
    }
    s.__apxOrderStyle=true;
  }catch(_){}
  return s;
}
if(LW&&typeof LW.createChart==='function'&&!LW.__apxPolished){
  var oc=LW.createChart;
  LW.createChart=function(){
    var chart=oc.apply(this,arguments);
    if(chart&&typeof chart.addCandlestickSeries==='function'&&!chart.__apxOrder){
      chart.__apxOrder=true;
      var ac=chart.addCandlestickSeries;
      chart.addCandlestickSeries=function(){return wrapSeries(ac.apply(this,arguments));};
    }
    return chart;
  };
  LW.__apxPolished=true;
}
/* احتياط: لو أنشئت السلسلة قبل تحميل هذا الملف */
setInterval(function(){try{if(typeof candleSeries!=='undefined'&&candleSeries)wrapSeries(candleSeries);}catch(_){}},600);
})();
