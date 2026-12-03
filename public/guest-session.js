/* Public browsing adapter. Authentication is owned by session-core.js. */
(function(){
'use strict';
var page=location.pathname.split('/').pop()||'index.html';
function login(next){location.href='login.html?next='+encodeURIComponent(next||page);}
function paint(){
 var verified=ApexSession.verified();
 var row=document.getElementById('buySellRow');if(row)row.style.display=verified?'flex':'none';
 var btn=document.getElementById('guestTradeBtn');if(btn)btn.style.display=verified?'none':'block';
 var longs=document.querySelector('.lsbtns');if(longs){longs.style.display=verified?'grid':'none';var b=document.getElementById('guestFuturesLogin');if(!b){b=document.createElement('button');b.id='guestFuturesLogin';b.className='guest-login-button';b.textContent='تسجيل الدخول';b.addEventListener('click',function(){login();});longs.parentNode.insertBefore(b,longs);}b.style.display=verified?'none':'block';}
 var banner=document.getElementById('guestBanner');if(banner)banner.style.display=verified?'none':'flex';
}
window.ApexGuest={verified:function(){return ApexSession.verified();},allow:function(){if(ApexSession.verified())return true;login();return false;},login:login};
document.addEventListener('DOMContentLoaded',paint);
window.addEventListener('apex:session-reset',paint);window.addEventListener('apex:session-verified',paint);
document.addEventListener('click',function(ev){var a=ev.target.closest&&ev.target.closest('a[href]');if(!a)return;var u=new URL(a.getAttribute('href'),location.href);if(u.origin===location.origin&&/(wallet|deposit|withdraw|transfer|assets|settings|profile)\.html$/i.test(u.pathname)&&!ApexSession.verified()){ev.preventDefault();ev.stopImmediatePropagation();login(u.pathname.split('/').pop()+u.search);}},true);
})();
