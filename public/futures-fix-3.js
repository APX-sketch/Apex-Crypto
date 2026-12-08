
/* السحب للأعلى من حافة الأسفل يفتح «الساحة» كصفحة كاملة (مثل بينانس) */
(function(){
  var armed=false,sy=0;
  function open(){
    try{sessionStorage.setItem('sq_from','app');}catch(e){}
    document.documentElement.classList.add('sq-leaving');
    setTimeout(function(){location.href='square.html';},140);
  }
  document.addEventListener('touchstart',function(e){
    armed=false;
    if(document.querySelector('.chartwrap.max'))return;
    if(e.touches.length!==1)return;
    if(e.touches[0].clientY<window.innerHeight-110)return;
    if(e.target.closest('input,textarea,select,canvas,[contenteditable="true"],[data-noswipe]'))return;
    armed=true;sy=e.touches[0].clientY;
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!armed||e.touches.length!==1)return;
    if(sy-e.touches[0].clientY>64){armed=false;open();}
  },{passive:true});
  document.addEventListener('touchend',function(){armed=false;},{passive:true});
})();
