/* Apex futures — interaction bindings keyed to the real markup. */
(function(){
  'use strict';
  var $=function(id){return document.getElementById(id);};
  function on(el,fn){if(!el)return;el.addEventListener('click',function(event){if(fn.call(el,event)===false)event.preventDefault();});}
  function call(name){return function(){if(typeof window[name]==='function')return window[name].apply(this,arguments);};}
  function closeModalOf(el){var modal=el&&el.closest?el.closest('.modal'):null;if(modal)modal.classList.remove('show');}

  on(document.querySelector('.chartmax'),call('toggleChartMax'));
  on($('chartExit'),call('toggleChartMax'));
  function zoomChart(scale){if(typeof lwChart==='undefined'||!lwChart)return;var r=lwChart.timeScale().getVisibleLogicalRange();if(!r)return;var center=(r.from+r.to)/2,half=Math.max(5,Math.min(5000,(r.to-r.from)/2*scale));lwChart.timeScale().setVisibleLogicalRange({from:center-half,to:center+half});}
  on($('chartZoomIn'),function(){zoomChart(0.8);});on($('chartZoomOut'),function(){zoomChart(1.25);});
  on($('otMarket'),function(){if(typeof setOrderType==='function')setOrderType('market');});
  on($('otLimit'),function(){if(typeof setOrderType==='function')setOrderType('limit');});

  // Margin percentage chips only (the leverage chips live inside the modal).
  var tradeCard=document.querySelector('.tcard');
  if(tradeCard){[].forEach.call(tradeCard.querySelectorAll('.pct'),function(chip,index){var ratios=[0.25,0.5,0.75,1];on(chip,function(){if(typeof setPct==='function')setPct(ratios[index]||0.25);});});}

  on(document.querySelector('.lsbtn.long'),function(){if(typeof openPos==='function')openPos('long');});
  on(document.querySelector('.lsbtn.short'),function(){if(typeof openPos==='function')openPos('short');});

  [].forEach.call(document.querySelectorAll('.ptabs .ptab'),function(tab,index){on(tab,function(){
    if(typeof switchPane!=='function')return;
    if(index===0)return switchPane('ordPane',this);
    if(index===1)return switchPane('posPane',this);
    switchPane('histPane',this);
  });});
  on($('histTabBtn'),function(){if(typeof switchPane==='function')switchPane('histPane',this);});

  // Close by backdrop or X, scoped to the modal that owns the control.
  [].forEach.call(document.querySelectorAll('.modal .mbg,.modal .mh .x'),function(el){on(el,function(){closeModalOf(this);});});

  var levModal=$('mLev');
  if(levModal){
    var steps=levModal.querySelectorAll('.levbig .step');
    on(steps[0],function(){if(typeof stepLev==='function')stepLev(-1);});
    on(steps[1],function(){if(typeof stepLev==='function')stepLev(1);});
    var range=$('levRange');
    if(range)range.addEventListener('input',function(){if(typeof onLevRange==='function')onLevRange(this.value);});
    on(levModal.querySelector('.mconfirm'),call('confirmLev'));
  }

  var closeModal=$('mClose');
  if(closeModal){
    var csteps=closeModal.querySelectorAll('.levbig .step');
    on(csteps[0],function(){if(typeof stepClosePct==='function')stepClosePct(-10);});
    on(csteps[1],function(){if(typeof stepClosePct==='function')stepClosePct(10);});
    var crange=$('closeRange');
    if(crange)crange.addEventListener('input',function(){if(typeof onCloseRange==='function')onCloseRange(this.value);});
    [].forEach.call(closeModal.querySelectorAll('.otype button'),function(button,index){var values=[25,50,75,100];on(button,function(){if(typeof setClosePct==='function')setClosePct(values[index]);});});
    on(closeModal.querySelector('.mconfirm'),call('confirmClose'));
  }

  var tpslModal=$('mTpsl');
  if(tpslModal){
    var confirms=tpslModal.querySelectorAll('.mconfirm');
    on(confirms[0],call('confirmTpSl'));
    on(confirms[1],call('clearTpSl'));
  }

})();
