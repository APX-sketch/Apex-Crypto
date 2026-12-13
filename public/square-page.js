
const $=id=>document.getElementById(id);
const SESS=(()=>{try{return JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};}catch(_){return {};}})();
const TOKEN=SESS.token||localStorage.getItem('apex_token')||'';
/* علامة التوثيق: زرقاء (حساب موثّق) أو ذهبية (حساب رسمي/شريك) مثل بينانس */
function VBADGE(k){
  var g=(k==='gold');
  return '<svg class="vchk" viewBox="0 0 24 24" aria-label="موثّق"><circle cx="12" cy="12" r="10" fill="'+(g?'#e0a615':'#1d9bf0')+'"/><path d="M7.1 12.4l3.1 3.2 6.6-6.8" fill="none" stroke="'+(g?'#231a02':'#fff')+'" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
/* Private, bounded, in-memory cache: no personalized response is persisted or shared. */
const newsCache=new Map(),newsReads=new Map();let cacheGeneration=0;
function clearNewsCache(){cacheGeneration++;newsCache.clear();newsReads.clear();}
function cacheTTL(path){if(path.startsWith('/api/square/hashtags/trending?'))return 300000;if(path.startsWith('/api/square/posts?'))return 30000;if(/\/comments$|\/stats$/.test(path))return 15000;return 0;}
function api(path,opts){
 opts=opts||{};const method=(opts.method||'GET').toUpperCase(),ttl=method==='GET'?cacheTTL(path):0;
 const key=TOKEN+'|'+path,now=Date.now();if(method!=='GET')clearNewsCache();
 const hit=newsCache.get(key);if(ttl&&hit&&now-hit.at<ttl)return Promise.resolve(structuredClone(hit.value));
 if(ttl&&newsReads.has(key))return newsReads.get(key).then(structuredClone);
 const generation=cacheGeneration;opts.headers=Object.assign({'Authorization':'Bearer '+TOKEN},opts.headers||{});if(opts.body&&!opts.headers['Content-Type'])opts.headers['Content-Type']='application/json';
 const request=fetch(path,opts).then(r=>r.json().then(j=>{if(!r.ok)throw (j&&j.error)||('http_'+r.status);if(j?.ok===false)throw j.error||'request_failed';
  if(ttl&&generation===cacheGeneration){newsCache.set(key,{at:Date.now(),value:structuredClone(j)});if(newsCache.size>24)newsCache.delete(newsCache.keys().next().value);}return j;
 })).finally(()=>{if(newsReads.get(key)===request)newsReads.delete(key);});
 if(ttl)newsReads.set(key,request);return request.then(structuredClone);
}
window.addEventListener('pagehide',clearNewsCache);
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
const AVC=['#e0a615','#2f83fb','#e256c9','#0ecb81','#f6465d','#7c3aed','#ff7a45','#11b5c9'];
function avColor(s){s=String(s||'?');let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))>>>0;return AVC[h%AVC.length];}
function avatar(name,cls){var c=avColor(name||'?');return '<div class="av'+(cls?' '+cls:'')+'" style="background:'+c+'">'+esc((name||'?').charAt(0).toUpperCase())+'</div>';}
function timeAgo(t){t=+t;var s=Math.floor((Date.now()-t)/1000);if(s<60)return 'الآن';if(s<3600)return Math.floor(s/60)+' د';if(s<86400)return Math.floor(s/3600)+' س';return Math.floor(s/86400)+' ي';}
function fmtText(s){s=esc(s);s=s.replace(/\$([A-Za-z]{2,10})/g,'<span class="cashtag">$$$1</span>');s=s.replace(/#([0-9A-Za-z_\u0600-\u06FF]{1,50})/g,function(m,g){return '<span class="hashtag" data-sq-action="filterTag" data-sq-value="'+g.toLowerCase().replace(/[^0-9a-z_\u0600-\u06FF]/g,'')+'">#'+g+'</span>';});return s;}
function heart(){return '<svg viewBox="0 0 24 24"><path d="M12 21s-7-4.5-9.5-9A5 5 0 0112 5a5 5 0 019.5 7c-2.5 4.5-9.5 9-9.5 9z"/></svg>';}
function bubble(){return '<svg viewBox="0 0 24 24"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>';}
function reicon(){return '<svg viewBox="0 0 24 24"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>';}
function staticon(){return '<svg viewBox="0 0 24 24"><path d="M18 20V10M12 20V4M6 20v-6"/></svg>';}
function shareicon(){return '<svg viewBox="0 0 24 24"><path d="M4 12v7a1 1 0 001 1h14a1 1 0 001-1v-7M16 6l-4-4-4 4M12 2v14"/></svg>';}
function fmtNum(n){n=+n||0;if(n>=1e6)return (n/1e6).toFixed(n>=1e7?0:1).replace(/\.0$/,'')+'M';if(n>=1e3)return (n/1e3).toFixed(n>=1e4?0:1).replace(/\.0$/,'')+'K';return ''+n;}
function okBand(msg){
  var b=$('okBand');if(!b)return;
  $('okMsg').textContent=msg||'تمت إعادة النشر';
  b.classList.remove('on');void b.offsetWidth;b.classList.add('on');
  if(navigator.vibrate){try{navigator.vibrate([0,18,40,18]);}catch(e){}}
  clearTimeout(window._okt);
  window._okt=setTimeout(function(){b.classList.remove('on');},2400);
}
function toast(msg){var t=$('toast');if(!t)return;t.textContent=msg;t.classList.add('on');clearTimeout(window._tt);window._tt=setTimeout(function(){t.classList.remove('on');},2200);}
var VIEWED={};
var _io=('IntersectionObserver' in window)?new IntersectionObserver(function(entries){entries.forEach(function(en){if(!en.isIntersecting)return;var id=en.target.getAttribute('data-pid');_io.unobserve(en.target);if(!id||VIEWED[id])return;VIEWED[id]=1;api('/api/square/posts/'+id+'/view',{method:'POST'}).then(function(d){var p=POSTS.find(function(x){return +x.id===+id;});if(p&&d&&d.views!=null){p.views=d.views;var el=document.querySelector('.post[data-pid="'+id+'"] .pact.stat span');if(el)el.textContent=fmtNum(d.views);}}).catch(function(){});});},{threshold:0.5}):null;
function observeViews(){if(!_io)return;document.querySelectorAll('.post').forEach(function(el){_io.observe(el);});}
let FILTER='discover',QSTR='',CUR=null,PENDING_IMG=null,POSTS=[],TAG='',PENDING_VIDEO=null;
var feedFlight=null,feedSeq=0,feedRetryAt=0,feedFailures=0,feedSignature='';
const feedReadAt=new Map();
function load(force=false){
 if(force){clearNewsCache();if(feedFlight){feedFlight.controller.abort();feedFlight=null;feedSeq++;}}
 if(document.hidden||Date.now()<feedRetryAt)return Promise.resolve();
 const key=[FILTER,QSTR,TAG].join('|');
 if(!force&&feedSignature.startsWith(key+'|')&&feedReadAt.has(key)&&Date.now()-feedReadAt.get(key)<15000)return Promise.resolve();
 if(feedFlight&&feedFlight.key===key)return feedFlight.work;
 if(feedFlight)feedFlight.controller.abort();
 const controller=new AbortController();
 const seq=++feedSeq;
 const work=api('/api/square/posts?filter='+encodeURIComponent(FILTER)+'&q='+encodeURIComponent(QSTR)+(TAG?'&tag='+encodeURIComponent(TAG):''),{signal:controller.signal}).then(d=>{
  if(seq!==feedSeq||document.hidden)return;
  if(d&&d.ok===false&&!((d.posts||[]).length))throw Error(d.error||'feed_unavailable');
  feedFailures=0;feedRetryAt=0;feedReadAt.set(key,Date.now());if(feedReadAt.size>32)feedReadAt.delete(feedReadAt.keys().next().value);POSTS=(d&&d.posts)||[];
  const signature=key+'|'+JSON.stringify(POSTS);if(signature!==feedSignature){feedSignature=signature;render();}
 }).catch(err=>{if(seq!==feedSeq||document.hidden)return;feedRetryAt=Date.now()+Math.min(120000,15000*2**Math.min(feedFailures++,3));if(!POSTS.length)showFeedError(String(err));else toast('تعذّر تحديث الأخبار، سنحاول لاحقاً.');})
 .finally(()=>{if(feedFlight&&feedFlight.work===work)feedFlight=null;});
 feedFlight={key,work,controller};return work;
}
function showFeedError(msg,hint){
  $('feed').innerHTML='<div style="padding:44px 22px;text-align:center;color:var(--muted)">'+
    '<div style="font-size:38px">⚠️</div><b style="color:var(--txt);display:block;margin:6px 0 4px">تعذّر التحميل</b>'+
    (msg?('<div style="font-size:11.5px;color:var(--muted);direction:ltr;word-break:break-word;background:var(--panel2);border:1px solid var(--border);border-radius:10px;padding:8px;margin:8px auto;max-width:330px">'+esc(msg)+'</div>'):'')+
    (hint?('<div style="font-size:11px;color:var(--muted)">'+esc(hint)+'</div>'):'')+
    '<div style="margin-top:12px"><button class="chip" id="retryBtn">إعادة المحاولة</button></div></div>';
  var rb=document.getElementById('retryBtn');if(rb)rb.addEventListener('click',function(){feedRetryAt=0;feedReadAt.clear();load(true);});
}
function filterTag(tag){tag=String(tag||'').toLowerCase();if(!tag)return;TAG=tag;var tb=$('tagbar');if(tb){tb.style.display='flex';tb.innerHTML='<b>#'+esc(tag)+'</b><button class="clr" data-sq-action="clearTag">✕ إزالة الوسم</button>';}try{window.scrollTo(0,0);}catch(e){}load();}
function clearTag(){TAG='';var tb=$('tagbar');if(tb){tb.style.display='none';tb.innerHTML='';}load();}
var trendingFlight=null,trendingAt=0,trendingRetryAt=0;
function loadTrending(){if(document.hidden||Date.now()<trendingRetryAt||trendingFlight||(trendingAt&&Date.now()-trendingAt<300000))return;trendingFlight=api('/api/square/hashtags/trending?limit=14').then(function(d){trendingAt=Date.now();var tags=(d&&d.tags)||[];var box=$('trends');if(!box)return;if(!tags.length){box.style.display='none';return;}box.style.display='flex';box.innerHTML='<span class="tlabel">الوسوم الرائجة</span>'+tags.map(function(t){return '<button class="trend" data-sq-action="filterTag" data-sq-value="'+esc(String(t.tag).replace(/[^0-9a-z_\u0600-\u06FF]/g,''))+'">#'+esc(t.tag)+'<b>'+fmtNum(t.n)+'</b></button>';}).join('');}).catch(function(){trendingRetryAt=Date.now()+60000;}).finally(function(){trendingFlight=null;});}
window.filterTag=filterTag;window.clearTag=clearTag;
var MYID=Number(SESS.id||SESS.uid||0)||0;
function trashIco(){return '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';}
function isMine(p){return MYID>0&&Number(p.user_id)===MYID;}
function delPost(id,ev){if(ev)ev.stopPropagation();var p=POSTS.find(function(x){return +x.id===+id;});if(!p||!isMine(p)){toast('يمكنك حذف منشوراتك فقط');return;}if(!confirm('إخفاء هذا المنشور من الساحة؟\nالتفاعلات تبقى محفوظة في قاعدة البيانات.'))return;api('/api/square/posts/'+id,{method:'DELETE'}).then(function(){POSTS=POSTS.filter(function(x){return +x.id!==+id;});render();toast('تم إخفاء المنشور ✓');}).catch(function(e){if(String(e)==='forbidden')toast('لا تملك صلاحية حذف هذا المنشور');else toast('تعذّر الحذف، حاول مجدداً');});}
window.delPost=delPost;
/* ===== قائمة خيارات المنشور (⋮) + مهتم/غير مهتم + حفظ + بلاغ ===== */
function moreIco(){return '<svg viewBox="0 0 24 24" style="fill:none"><circle cx="12" cy="5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="19" r="1.6" fill="currentColor"/></svg>';}
function plusIco(){return '<svg viewBox="0 0 24 24" style="fill:none"><path d="M12 5v14M5 12h14"/></svg>';}
function minusIco(){return '<svg viewBox="0 0 24 24" style="fill:none"><path d="M5 12h14"/></svg>';}
function saveIco(){return '<svg viewBox="0 0 24 24" style="fill:none"><path d="M6 3h12a1 1 0 011 1v17l-7-4-7 4V4a1 1 0 011-1z"/></svg>';}
function flagIco(){return '<svg viewBox="0 0 24 24" style="fill:none"><path d="M5 21V4h9l-1 3h6l-2 5 2 5h-6l1 4H5"/></svg>';}
var MENU_PID=null,REP_PID=null,REP_REASON='';
function findPost(id){return POSTS.find(function(x){return +x.id===+id;});}
function closeMenu(){var m=$('pmenu');if(m){m.classList.remove('on');m.innerHTML='';}MENU_PID=null;}
window.closeMenu=closeMenu;
function toggleMenu(id,ev){
  if(ev){ev.preventDefault();ev.stopPropagation();}
  var m=$('pmenu');if(!m)return;
  if(MENU_PID!==null&&+MENU_PID===+id&&m.classList.contains('on')){closeMenu();return;}
  var p=findPost(id);if(!p)return;
  MENU_PID=id;
  var voted=+p.my_vote||0, saved=+p.saved>0;
  var html='';
  html+='<button class="mi'+(voted===1?' act':'')+'" data-sq-action="vote" data-sq-value="'+id+'" data-sq-direction="in"><i>'+plusIco()+'</i>مهتم</button>';
  html+='<button class="mi'+(voted===-1?' act':'')+'" data-sq-action="vote" data-sq-value="'+id+'" data-sq-direction="out"><i>'+minusIco()+'</i>غير مهتم</button>';
  html+='<button class="mi'+(saved?' act':'')+'" data-sq-action="savePost" data-sq-value="'+id+'"><i>'+saveIco()+'</i>'+(saved?'إزالة من المحفوظات':'حفظ المنشور')+'</button>';
  html+='<button class="mi danger" data-sq-action="openReport" data-sq-value="'+id+'"><i>'+flagIco()+'</i>الإبلاغ عن المنشور</button>';
  if(isMine(p)){html+='<div class="msep"></div><button class="mi danger" data-sq-action="delPost" data-sq-value="'+id+'"><i>'+trashIco()+'</i>حذف المنشور</button>';}
  m.innerHTML=html;m.classList.add('on');
  try{
    var r=(ev?.target?.closest('.morebtn')||ev?.currentTarget)?.getBoundingClientRect();
    var w=200,h=m.offsetHeight||200;
    var left=r.right-w;if(left<8)left=8;
    if(left+w>window.innerWidth-8)left=window.innerWidth-w-8;
    var top=r.bottom+6;if(top+h>window.innerHeight-12)top=Math.max(8,r.top-h-6);
    m.style.left=left+'px';m.style.top=top+'px';
  }catch(e){}
}
window.toggleMenu=toggleMenu;
document.addEventListener('click',function(e){
  var m=$('pmenu');if(!m||!m.classList.contains('on'))return;
  if(e.target.closest('#pmenu')||e.target.closest('.morebtn'))return;
  closeMenu();
},{passive:true});
window.addEventListener('scroll',function(){if(MENU_PID!==null)closeMenu();},{passive:true});
function vote(id,dir,ev){if(ev){ev.preventDefault();ev.stopPropagation();}closeMenu();
  api('/api/square/posts/'+id+'/vote',{method:'POST',body:JSON.stringify({vote:dir})}).then(function(d){
    var v=d&&typeof d.vote==='number'?d.vote:0;
    if(v===-1&&dir==='out'){POSTS=POSTS.filter(function(x){return +x.id!==+id;});render();}
    else{var q=findPost(id);if(q)q.my_vote=v;render();}
    toast(dir==='in'?'سجّلنا اهتمامك — سنعرض لك المزيد مثل هذا':'تم — سنقلّل منشورات مثل هذا');
  }).catch(function(){toast('تعذّر تسجيل رأيك، حاول مجدداً');});}
function savePost(id,ev){if(ev){ev.preventDefault();ev.stopPropagation();}closeMenu();
  api('/api/square/posts/'+id+'/save',{method:'POST'}).then(function(d){
    var p=findPost(id);if(p)p.saved=(d&&d.saved)?1:0;
    render();
    toast(d&&d.saved?'تم حفظ المنشور ✓ — تجده في «المحفوظات»':'أُزيل من المحفوظات');
  }).catch(function(){toast('تعذّر الحفظ، حاول مجدداً');});}
function openReport(id,ev){if(ev){ev.preventDefault();ev.stopPropagation();}closeMenu();REP_PID=id;REP_REASON='';
  var box=$('repReasons');if(box){Array.prototype.forEach.call(box.querySelectorAll('.rs'),function(b){b.classList.remove('sel');});}
  var n=$('repNote');if(n)n.value='';
  $('repMask').classList.add('on');}
function closeReport(){$('repMask').classList.remove('on');REP_PID=null;REP_REASON='';}
function pickReason(btn){var box=$('repReasons');if(box)Array.prototype.forEach.call(box.querySelectorAll('.rs'),function(b){b.classList.remove('sel');});btn.classList.add('sel');REP_REASON=btn.dataset.r||'';}
function sendReport(){if(!REP_PID){return;}if(!REP_REASON){toast('اختر سبب البلاغ أولاً');return;}
  var note=($('repNote')&&$('repNote').value||'').trim();
  var btn=$('repBtn');if(btn)btn.disabled=true;
  api('/api/square/posts/'+REP_PID+'/report',{method:'POST',body:JSON.stringify({reason:REP_REASON,note:note})}).then(function(){
    if(btn)btn.disabled=false;closeReport();toast('تم إرسال البلاغ — شكراً لمساعدتنا ✓');
  }).catch(function(e){if(btn)btn.disabled=false;toast('تعذّر إرسال البلاغ، حاول مجدداً');});}
window.vote=vote;window.savePost=savePost;window.openReport=openReport;window.closeReport=closeReport;window.sendReport=sendReport;
(function(){var box=document.getElementById('repReasons');if(box)box.addEventListener('click',function(e){var b=e.target.closest('.rs');if(b)pickReason(b);});})();
function kindBadge(k){k=String(k||'post');if(k==='news')return '<i class="kbd news">خبر</i>';if(k==='ads')return '<i class="kbd ads">إعلان</i>';if(k==='analysis')return '<i class="kbd ana">تحليل</i>';return '';}
function render(){var feed=$('feed');const existingImages=new Map();feed.querySelectorAll('.post[data-pid] .pimg').forEach(img=>{const src=img.getAttribute('src')||img.dataset.newsSrc;if(src)existingImages.set(img.closest('.post').dataset.pid+'|'+src,img);});
  var list=POSTS;
  if(!list.length){feed.innerHTML='<div style="padding:54px 24px;text-align:center;color:var(--muted)"><div style="font-size:40px;margin-bottom:10px">📝</div><b style="display:block;color:var(--txt);margin-bottom:6px">لا منشورات بعد</b><p style="font-size:12.5px">كن أول من ينشر — اضغط زر +</p></div>';return;}
  feed.innerHTML=list.map(function(p){
    var liked=+p.liked>0,reposted=+p.reposted>0,saved=+p.saved>0,voted=+p.my_vote||0;
    var vb='';
    if(voted===1)vb+='<span class="vbadge up">مهتم</span>';
    else if(voted===-1)vb+='<span class="vbadge down">غير مهتم</span>';
    if(saved)vb+='<span class="vbadge sv">محفوظ</span>';
    // إعادة النشر تظهر كمنشور عادي باسم مَن أعاد النشر (بلا شريط إضافي)
    var dname=p.display_author||p.author||'مستخدم';
    var off=Number(p.user_id)===0;  // المنشورات الرسمية باسم المنصة
    var _pv=Number(p.is_repost)>0?Number(p.display_verified):Number(p.verified);var _pk=Number(p.is_repost)>0?p.display_vkind:p.verified_kind;
    var vk=off?'blue':(_pk==='gold'?'gold':(_pv===1?'blue':''));
    return '<div class="post" data-pid="'+p.id+'">'+
      '<div class="phead">'+avatar(dname,off?'ofc':(vk==='gold'?'vfy-g':(vk==='blue'?'vfy-b':'')))+
      '<div class="who"><b>'+esc(dname)+(vk?VBADGE(vk):'')+'</b><span>'+kindBadge(p.kind)+' '+timeAgo(p.created_at)+(p.tag?(' • $'+esc(p.tag)):'')+'</span>'+vb+'</div>'+
      '<button class="morebtn" title="خيارات المنشور" data-sq-action="toggleMenu" data-sq-value="'+p.id+'">'+moreIco()+'</button>'+
      '</div>'+
      '<div class="ptext">'+fmtText(p.content)+'</div>'+
      (newsImageURL(p.image)?'<img class="pimg" data-news-src="'+esc(newsImageURL(p.image))+'" alt="صورة المنشور" loading="lazy" decoding="async">':'')+
      (+p.has_video?videoCard(p.id):'')+
      '<div class="pacts">'+
      '<div class="pact" data-sq-action="openCmt" data-sq-value="'+p.id+'">'+bubble()+'<span>'+fmtNum(+p.comments||0)+'</span></div>'+
      '<div class="pact repost'+(reposted?' reposted':'')+'" data-sq-action="repost" data-sq-value="'+p.id+'">'+reicon()+'<span>'+fmtNum(+p.reposts||0)+'</span></div>'+
      '<div class="pact like'+(liked?' liked':'')+'" data-sq-action="like" data-sq-value="'+p.id+'">'+heart()+'<span>'+fmtNum(+p.likes||0)+'</span></div>'+
      '<div class="pact stat" data-sq-action="openStats" data-sq-value="'+p.id+'">'+staticon()+'<span>'+fmtNum(+p.views||0)+'</span></div>'+
      '<div class="pact" data-sq-action="sharePost" data-sq-value="'+p.id+'">'+shareicon()+'</div>'+
      '</div></div>';
  }).join('');feed.querySelectorAll('.post[data-pid] .pimg').forEach(img=>{const key=img.closest('.post').dataset.pid+'|'+img.dataset.newsSrc;const old=existingImages.get(key);if(old)img.replaceWith(old);});observeViews();observeNewsImages();}
function like(id){api('/api/square/posts/'+id+'/like',{method:'POST'}).then(function(d){var p=POSTS.find(function(x){return +x.id===+id;});if(p){p.likes=d.likes;p.liked=d.liked?1:0;}render();}).catch(function(){});}
function repost(id){api('/api/square/posts/'+id+'/repost',{method:'POST'}).then(function(d){var p=POSTS.find(function(x){return +x.id===+id;});if(p){p.reposts=d.reposts;p.reposted=d.reposted?1:0;}render();if(d.reposted){okBand('تمت إعادة النشر ✓ — صارت في منشوراتك');toast('يمكنك رؤيتها في ملفك الشخصي');}else{toast('أُلغيت إعادة النشر');}load(true);}).catch(function(){});}
function statRow(ic,label,n){return '<div class="statrow"><span class="si">'+ic+'</span><span class="sl">'+label+'</span><b class="sn">'+fmtNum(n)+'</b></div>';}
function openStats(id){$('statBody').innerHTML='<div style="color:var(--muted);text-align:center;padding:20px 0;font-size:13px">...جارٍ التحميل</div>';$('statMask').classList.add('on');api('/api/square/posts/'+id+'/stats').then(function(d){var s=d.stats||{};$('statBody').innerHTML=statRow('👁️','المشاهدات',s.views)+statRow('❤️','الإعجابات',s.likes)+statRow('💬','التعليقات',s.comments)+statRow('🔁','إعادة النشر',s.reposts);}).catch(function(){$('statBody').innerHTML='<div style="color:var(--muted);text-align:center;padding:16px">تعذّر جلب الإحصائيات</div>';});}
function closeStats(){$('statMask').classList.remove('on');}
function sharePost(id){var p=POSTS.find(function(x){return +x.id===+id;});var url=location.origin+location.pathname+'#post-'+id;var txt=(p&&p.content)?p.content:'Apex Square';if(navigator.share){navigator.share({title:'Apex Square',text:txt,url:url}).catch(function(){});}else if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(url).then(function(){toast('تم نسخ رابط المنشور ✓');}).catch(function(){toast(url);});}else{toast(url);}}
function openCmt(id){CUR=id;$('cmtList').innerHTML='<div style="color:var(--muted);text-align:center;padding:20px 0;font-size:13px">...جارٍ التحميل</div>';$('cmtMask').classList.add('on');api('/api/square/posts/'+id+'/comments').then(function(d){var cs=d.comments||[];$('cmtList').innerHTML=cs.length?cs.map(function(c){var cvk=(c.verified_kind==='gold'?'gold':(Number(c.verified)===1?'blue':''));return '<div class="cmt">'+avatar(c.author,'av'+(cvk==='gold'?' vfy-g':(cvk==='blue'?' vfy-b':'')))+'<div class="cb"><b>'+esc(c.author)+(cvk?VBADGE(cvk):'')+'</b><p>'+fmtText(c.content)+'</p><span>'+timeAgo(c.created_at)+'</span></div></div>';}).join(''):'<div style="color:var(--muted);text-align:center;padding:20px 0;font-size:13px">لا تعليقات بعد — كن الأول</div>';}).catch(function(){});}
function closeCmt(){$('cmtMask').classList.remove('on');}
function addCmt(){var v=($('cmtInput').value||'').trim();if(!v||!CUR)return;api('/api/square/posts/'+CUR+'/comments',{method:'POST',body:JSON.stringify({content:v})}).then(function(){$('cmtInput').value='';var cur=CUR;openCmt(cur);load(true);}).catch(function(){});}
var publishBusy=false,imageBusy=false,imageSeq=0,videoSeq=0;
function setPublishButton(){const button=$('pubBtn');button.disabled=imageBusy||publishBusy;button.textContent=publishBusy?'جارٍ النشر…':imageBusy?'جارٍ ضغط الصورة…':'نشر';}
function openCompose(){if(publishBusy)return;imageSeq++;videoSeq++;imageBusy=false;PENDING_IMG=null;PENDING_VIDEO=null;$('ta').value='';$('imgInput').value='';$('vidInput').value='';$('imgPreview').replaceChildren();$('vidPreview').replaceChildren();setPublishButton();$('composeMask').classList.add('on');setTimeout(()=>{$('ta').focus();},120);}
function closeCompose(){if(publishBusy)return;imageSeq++;videoSeq++;imageBusy=false;setPublishButton();$('composeMask').classList.remove('on');}
function previewImage(result){const preview=$('imgPreview');preview.replaceChildren();const img=document.createElement('img');img.src=result.data;img.alt='معاينة الصورة المضغوطة';const remove=document.createElement('button');remove.className='rm';remove.dataset.sqAction='removeImg';remove.textContent='×';remove.type='button';remove.setAttribute('aria-label','إزالة الصورة');const info=document.createElement('p');info.className='image-compression-note';const saving=Math.max(0,100-result.bytes/result.originalBytes*100);info.textContent='الصورة جاهزة: '+Math.ceil(result.bytes/1024)+' كيلوبايت'+(saving>=1?' · تخفيض الحجم '+saving.toFixed(0)+'%':'')+' · '+result.width+' × '+result.height;preview.append(img,remove,info);}
async function publish(){
 if(imageBusy||publishBusy)return;const content=($('ta').value||'').trim();if(!content&&!PENDING_IMG&&!PENDING_VIDEO)return;
 if(PENDING_IMG&&!window.SquareImageUpload?.validate(PENDING_IMG)){toast('تعذّر تأكيد ضغط الصورة؛ اخترها مجدداً.');return;}
 const m=content.match(/\$([A-Za-z]{2,10})/);publishBusy=true;setPublishButton();
 try{const result=await api('/api/square/posts',{method:'POST',body:JSON.stringify({content,image:PENDING_IMG||'',video:PENDING_VIDEO||'',tag:m?m[1].toUpperCase():''})});if(result?.ok!==true)throw Error('publish_failed');
  PENDING_IMG=null;PENDING_VIDEO=null;imageSeq++;videoSeq++;publishBusy=false;closeCompose();FILTER='discover';TAG='';feedRetryAt=0;feedReadAt.clear();const tb=$('tagbar');if(tb){tb.replaceChildren();tb.style.display='none';}document.querySelectorAll('#chips .chip').forEach(c=>c.classList.toggle('active',c.dataset.f==='discover'));load(true);toast('تم النشر ✓');
 }catch(e){toast('تعذّر تأكيد النشر. بقيت الصورة والنص للمراجعة؛ تحقق من منشوراتك قبل إعادة الإرسال.');}
 finally{publishBusy=false;setPublishButton();}
}
async function handleImg(file){
 if(!file||publishBusy)return;const seq=++imageSeq;videoSeq++;PENDING_IMG=null;PENDING_VIDEO=null;imageBusy=true;setPublishButton();$('vidPreview').replaceChildren();$('imgPreview').textContent='جارٍ ضغط الصورة تلقائياً داخل جهازك…';
 try{if(!window.SquareImageUpload)throw Error('image_processor_unavailable');const result=await SquareImageUpload.compress(file);if(seq!==imageSeq)return;if(!SquareImageUpload.validate(result.data))throw Error('image_cannot_compact');PENDING_IMG=result.data;previewImage(result);}
 catch(e){if(seq===imageSeq){PENDING_IMG=null;$('imgPreview').textContent=e.message==='image_too_large'?'الصورة تتجاوز حد المعالجة الآمن (30 ميجابايت).':e.message==='unsupported_image'||e.message==='invalid_image'?'تعذّر قراءة صيغة الصورة. جرّب JPEG أو PNG أو WebP.':'تعذّر ضغط الصورة. لم يُرسل الملف الأصلي.';}}
 finally{if(seq===imageSeq){imageBusy=false;setPublishButton();}}
}
function removeImg(){if(publishBusy)return;imageSeq++;imageBusy=false;PENDING_IMG=null;setPublishButton();$('imgPreview').replaceChildren();$('imgInput').value='';}
function videoCard(id){return '<div class="pvid" id="pvid-'+id+'"><button class="pvidplay" data-sq-action="playPostVideo" data-sq-value="'+id+'"><svg viewBox="0 0 24 24" style="width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.9"><circle cx="12" cy="12" r="10"/><path d="M10 8l6 4-6 4z" fill="currentColor"/></svg> تشغيل الفيديو</button></div>';}
function playPostVideo(id){var box=$('pvid-'+id);if(!box)return;box.innerHTML='<div style="color:var(--muted);font-size:12px;padding:16px;text-align:center">…جارٍ التحميل</div>';api('/api/square/posts/'+id+'/video').then(function(d){if(d&&d.video){box.innerHTML='<video src="'+esc(d.video)+'" controls autoplay playsinline></video>';}else{box.innerHTML='<div style="color:var(--muted);font-size:12px;padding:16px;text-align:center">لا يوجد فيديو</div>';}}).catch(function(){box.innerHTML='<div style="color:var(--muted);font-size:12px;padding:16px;text-align:center">تعذّر تحميل الفيديو</div>';});}
function handleVideo(file){if(!file||publishBusy)return;if(file.size>1900000){toast('حجم الفيديو كبير — الحد نحو 1.8 ميجابايت.');return;}removeImg();const seq=++videoSeq;const reader=new FileReader();reader.addEventListener('load',()=>{if(seq!==videoSeq)return;PENDING_VIDEO=reader.result;PENDING_IMG=null;$('imgPreview').replaceChildren();const preview=$('vidPreview');preview.replaceChildren();const video=document.createElement('video');video.src=PENDING_VIDEO;video.controls=true;video.playsInline=true;video.style.cssText='width:100%;border-radius:12px;display:block';const remove=document.createElement('button');remove.className='rm';remove.dataset.sqAction='removeVid';remove.textContent='×';preview.append(video,remove);},{once:true});reader.readAsDataURL(file);}
function removeVid(){if(publishBusy)return;videoSeq++;PENDING_VIDEO=null;$('vidPreview').replaceChildren();$('vidInput').value='';}
window.like=like;window.openCmt=openCmt;window.closeCmt=closeCmt;window.addCmt=addCmt;window.closeCompose=closeCompose;window.publish=publish;window.removeImg=removeImg;window.repost=repost;window.openStats=openStats;window.closeStats=closeStats;window.sharePost=sharePost;window.playPostVideo=playPostVideo;window.removeVid=removeVid;
var _fab=$('fab');if(_fab)_fab.addEventListener('click',openCompose);
var _vi=$('vidInput');if(_vi)_vi.addEventListener('change',e=>handleVideo(e.target.files?.[0]));
var _ii=$('imgInput');if(_ii)_ii.addEventListener('change',function(e){handleImg(e.target.files&&e.target.files[0]);});
var _ch=$('chips');if(_ch)_ch.addEventListener('click',function(e){var b=e.target.closest('.chip');if(!b)return;document.querySelectorAll('.chip').forEach(function(c){c.classList.remove('active');});b.classList.add('active');FILTER=b.dataset.f;TAG='';var _tb=$('tagbar');if(_tb){_tb.style.display='none';_tb.innerHTML='';}load();});
var _q=$('q');if(_q)_q.addEventListener('input',function(e){QSTR=(e.target.value||'').trim();clearTimeout(window._qt);window._qt=setTimeout(load,300);});
[$('composeMask'),$('cmtMask'),$('statMask')].forEach(function(m){if(m)m.addEventListener('click',function(e){if(e.target===m){if(m.id==='composeMask')closeCompose();else m.classList.remove('on');}});});
(function(){try{var match=(location.hash||'').match(/tag=([^&]+)/);if(match&&match[1]){TAG=decodeURIComponent(match[1]).toLowerCase();const tagbar=$('tagbar');if(tagbar){tagbar.style.display='flex';const label=document.createElement('b');label.textContent='#'+TAG;const clear=document.createElement('button');clear.className='clr';clear.dataset.sqAction='clearTag';clear.textContent='✕ إزالة الوسم';tagbar.replaceChildren(label,clear);}}}catch(_){}})();
setTimeout(()=>{load();loadTrending();},0);
var feedTimer=null;
function startFeedTimer(){if(feedTimer||document.hidden)return;feedTimer=setInterval(()=>{if(document.hidden)return;const a=$('composeMask'),b=$('cmtMask');if(!a.classList.contains('on')&&!b.classList.contains('on')){load();loadTrending();}},45000);}
function stopFeedTimer(){clearInterval(feedTimer);feedTimer=null;}
startFeedTimer();document.addEventListener('visibilitychange',()=>{if(document.hidden)stopFeedTimer();else{startFeedTimer();observeNewsImages();load();loadTrending();}});window.addEventListener('pagehide',stopFeedTimer);window.addEventListener('pageshow',startFeedTimer);


function newsImageURL(value){try{const u=new URL(String(value||''),location.href);const allowed=[location.origin,window.APEX?.PRIMARY,window.APEX?.BACKUP].filter(Boolean);return allowed.includes(u.origin)&&/^\/api\/square\/posts\/\d+\/image$/.test(u.pathname)?u.href:'';}catch(_){return '';}}
var newsImageObserver=null;
const newsImageMargin=navigator.connection?.saveData?0:200;
function loadNewsImage(img){if(document.hidden||!img.isConnected)return;const r=img.getBoundingClientRect();if(r.bottom<=-newsImageMargin||r.top>=innerHeight+newsImageMargin||r.right<=0||r.left>=innerWidth)return;const src=img.dataset.newsSrc;if(src){img.addEventListener('error',()=>{img.alt='تعذّر تحميل صورة المنشور';},{once:true});img.src=src;img.removeAttribute('data-news-src');}else img.remove();}
function observeNewsImages(){if(!newsImageObserver&&'IntersectionObserver' in window)newsImageObserver=new IntersectionObserver(entries=>{entries.forEach(e=>{if(e.isIntersecting){loadNewsImage(e.target);if(!e.target.hasAttribute('data-news-src'))newsImageObserver.unobserve(e.target);}});},{rootMargin:newsImageMargin+'px 0px',threshold:0});if(newsImageObserver)newsImageObserver.disconnect();document.querySelectorAll('.pimg[data-news-src]').forEach(img=>{if(newsImageObserver)newsImageObserver.observe(img);loadNewsImage(img);});}
document.addEventListener('scroll',()=>{if(!document.hidden)document.querySelectorAll('.pimg[data-news-src]').forEach(loadNewsImage);},{passive:true,capture:true});
document.addEventListener('click',event=>{const el=event.target.closest('[data-sq-action]');if(!el)return;const action=el.dataset.sqAction,value=el.dataset.sqValue,id=Number(value);
 const simple={closeCompose,chooseImage:()=>$('imgInput').click(),chooseVideo:()=>$('vidInput').click(),publish,closeCmt,addCmt,closeStats,closeReport,sendReport,clearTag,removeImg,removeVid};
 if(action==='reportBackdrop'){if(event.target===el)closeReport();return;}if(simple[action]){event.preventDefault();simple[action]();return;}
 if(action==='filterTag'){event.preventDefault();filterTag(value);return;}
 if(!Number.isSafeInteger(id)||id<=0)return;event.preventDefault();
 const byId={toggleMenu,openCmt,repost,like,openStats,sharePost,savePost,openReport,playPostVideo};
 if(action==='vote')vote(id,el.dataset.sqDirection,event);else if(action==='delPost'){closeMenu();delPost(id);}else if(byId[action])byId[action](id,event);
});


(function(){
  if(window.__tabSwipe)return;window.__tabSwipe=1;
  var ROWS=[{box:'#chips',item:'.chip',act:'active',min:40}];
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
