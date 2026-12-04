
(function(){
  if(window.__tabSwipe)return;window.__tabSwipe=1;
  var ROWS=[{box:'.mcats',item:'.mcat',act:'on',min:40}];
  var st=document.createElement('style');
  st.textContent='.sw-pulse{animation:swPulse .3s cubic-bezier(.22,.61,.36,1)}@keyframes swPulse{0%{transform:scale(.9)}60%{transform:scale(1.06)}100%{transform:scale(1)}}@media (prefers-reduced-motion:reduce){.sw-pulse{animation:none}}';
  document.head.appendChild(st);
  function list(r){
    var box=document.querySelector(r.box);
    if(!box||box.offsetParent===null)return [];
    return Array.prototype.slice.call(box.querySelectorAll(r.item||'*'));
  }
  function current(r){var els=list(r);for(var i=0;i<els.length;i++){if(els[i].classList.contains(r.act))return i;}return 0;}
  function pickRow(dx){
    var a=Math.abs(dx),cand=[];
    for(var i=0;i<ROWS.length;i++){var r=ROWS[i];if(a>=r.min&&list(r).length>1)cand.push(r);}
    cand.sort(function(x,y){return y.min-x.min;});
    return cand[0]||null;
  }
  function inRow(el){
    for(var i=0;i<ROWS.length;i++){try{if(el.closest(ROWS[i].box))return true;}catch(e){}}
    return false;
  }
  function blocked(el){
    if(!el||el.nodeType!==1)return true;
    if(document.querySelector('.sheet.show,.drawer.show,.mdl.on,.mdl.show'))return true;
    if(el.closest('input,textarea,select,canvas,[data-noswipe],[contenteditable="true"]'))return true;
    if(inRow(el))return false;
    for(var n=el;n&&n!==document.body;n=n.parentElement){
      var cs=window.getComputedStyle(n);
      if((cs.overflowX==='auto'||cs.overflowX==='scroll')&&n.scrollWidth>n.clientWidth+6)return true;
    }
    return false;
  }
  function fire(el){
    try{el.scrollIntoView({behavior:'smooth',block:'nearest',inline:'center'});}catch(e){}
    el.click();
    el.classList.remove('sw-pulse');void el.offsetWidth;el.classList.add('sw-pulse');
  }
  var sx=0,sy=0,active=false,locked=0;
  document.addEventListener('touchstart',function(e){
    if(e.touches.length!==1)return;
    if(blocked(e.target))return;
    var t=e.touches[0];sx=t.clientX;sy=t.clientY;active=true;locked=0;
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!active||!e.touches[0])return;
    var dx=e.touches[0].clientX-sx,dy=e.touches[0].clientY-sy;
    if(!locked){
      if(Math.abs(dx)>9&&Math.abs(dx)>Math.abs(dy)*1.15)locked=1;
      else if(Math.abs(dy)>9)locked=-1;
    }
    if(locked===1&&e.cancelable)e.preventDefault();
  },{passive:false});
  document.addEventListener('touchend',function(e){
    if(!active)return;active=false;
    if(locked!==1)return;
    var t=e.changedTouches&&e.changedTouches[0];if(!t)return;
    var dx=t.clientX-sx,dy=t.clientY-sy;
    if(Math.abs(dy)>Math.abs(dx)*0.85)return;
    var r=pickRow(dx);if(!r)return;
    var els=list(r),i=current(r),j=i+(dx>0?1:-1);
    if(j<0||j>=els.length)return;
    fire(els[j]);
    try{if(navigator.vibrate)navigator.vibrate(6);}catch(err){}
  },{passive:true});
})();
