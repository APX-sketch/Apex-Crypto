(function(){try{var s=JSON.parse(localStorage.getItem('skygo_session')||'null');if(!s||!s.email){location.replace('login.html?next=square-stats.html');}}catch(e){location.replace('login.html');}})();

;
var $=function(id){return document.getElementById(id);};
var SESS=JSON.parse(localStorage.getItem('skygo_session')||'{}');
var TOKEN=SESS.token||localStorage.getItem('apex_token')||'';
function api(path){return fetch(path,{headers:{'Authorization':'Bearer '+TOKEN}}).then(function(r){return r.json().catch(function(){return{};}).then(function(j){if(!r.ok)throw (j&&j.error)||('http_'+r.status);return j;});});}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function fmtNum(n){n=+n||0;if(n>=1e6)return (n/1e6).toFixed(n>=1e7?0:1).replace(/\.0$/,'')+'M';if(n>=1e3)return (n/1e3).toFixed(n>=1e4?0:1).replace(/\.0$/,'')+'K';return ''+n;}
function fmtDec(n){n=+n||0;return (n%1===0)?(''+n):n.toFixed(1);}
function when(ts){try{var t=+ts;if(!t)return '';var d=new Date(t);var dd=(Date.now()-t)/86400000;if(dd<1)return 'اليوم';if(dd<2)return 'أمس';if(dd<7)return 'قبل '+Math.floor(dd)+' أيام';return d.toLocaleDateString('ar-EG',{day:'numeric',month:'short'});}catch(e){return '';}}
function kpi(cls,label,val){return '<div class="kpi '+cls+'"><div class="k">'+label+'</div><div class="v">'+fmtNum(val)+'</div></div>';}
function barChart(data){/* القيم تُحوَّل لأرقام قبل إدراجها في SVG (منع حقن وسوم عبر رد السيرفر) */
  data=(Array.isArray(data)?data:[]).map(function(v){var n=Number(v);return isFinite(n)&&n>=0?Math.min(n,1e9):0;});
  var n=data.length||1;var W=448,H=150,pad=18,bw=(W-pad*2)/n;var mx=Math.max.apply(null,data.concat([1]))||1;var bars='';for(var i=0;i<data.length;i++){var h=Math.max(2,Math.round((data[i]/mx)*(H-34)));var x=pad+i*bw+bw*0.18,w=bw*0.64,y=H-20-h;bars+='<rect class="cbar" x="'+x.toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+w.toFixed(1)+'" height="'+h+'" rx="3"></rect>';if(data[i]>0)bars+='<text class="clbl" x="'+(x+w/2).toFixed(1)+'" y="'+(y-4).toFixed(1)+'" text-anchor="middle">'+data[i]+'</text>';}var axis='<text class="clbl" x="'+pad+'" y="'+(H-6)+'">قبل 14 يوماً</text><text class="clbl" x="'+(W-pad)+'" y="'+(H-6)+'" text-anchor="end">اليوم</text>';return '<svg class="chart" viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none"><line class="cgrid" x1="'+pad+'" y1="'+(H-20)+'" x2="'+(W-pad)+'" y2="'+(H-20)+'"></line>'+bars+axis+'</svg>';}

function render(d){
  var t=d.totals||{},av=d.avg||{},me=(d.me&&d.me.name)||SESS.name||'';
  var html='';
  html+='<div class="kpis">'+kpi('','📝 المنشورات',t.posts)+kpi('b','👁️ المشاهدات',t.views)+'</div>';
  html+='<div class="kpis">'+kpi('r','❤️ الإعجابات',t.likes)+kpi('','💬 التعليقات',t.comments)+'</div>';
  html+='<div class="kpis"><div class="kpi gr" style="grid-column:1 / -1"><div class="k">🔁 إعادات النشر</div><div class="v">'+fmtNum(t.reposts)+'</div></div></div>';

  html+='<div class="card"><h3>📈 نشاطي اليومي (آخر 14 يوماً)<span class="hint">منشوراتي</span></h3>'+barChart(d.daily)+'</div>';

  var top=d.top||[];
  html+='<div class="card"><h3>🔥 أكثر منشوراتي تفاعلاً</h3>';
  if(!top.length) html+='<div class="empty">ما عندك منشورات بعد — انشر أول منشور وتصير تشوف أرقامه هنا.<br><a href="square.html">اذهب إلى Square</a></div>';
  else top.forEach(function(p,i){
    var score=(+p.likes||0)+(+p.comments||0)+(+p.reposts||0);
    var txt=(p.content||'').slice(0,120)||'📷 صورة';
    html+='<div class="toprow"><div class="rank">'+(i+1)+'</div><div class="tc"><div class="tt">'+esc(txt)+'</div><div class="ta">'+esc(when(p.created_at))+'</div></div>'+
          '<div class="tm"><b>'+fmtNum(score)+'</b><span>❤ '+fmtNum(p.likes)+' · 💬 '+fmtNum(p.comments)+'</span><span>🔁 '+fmtNum(p.reposts)+' · 👁 '+fmtNum(p.views)+'</span></div></div>';
  });
  html+='</div>';

  html+='<div class="card"><h3>📊 متوسط التفاعل لكل منشور<span class="hint">من منشوراتي</span></h3><div class="avg">'+
        '<div class="a"><div class="l">❤️ إعجابات / منشور</div><div class="n">'+fmtDec(av.likes)+'</div></div>'+
        '<div class="a"><div class="l">💬 تعليقات / منشور</div><div class="n">'+fmtDec(av.comments)+'</div></div>'+
        '<div class="a"><div class="l">🔁 إعادات / منشور</div><div class="n">'+fmtDec(av.reposts)+'</div></div>'+
        '<div class="a"><div class="l">👁️ مشاهدات / منشور</div><div class="n">'+fmtDec(av.views)+'</div></div>'+
        '</div></div>';

  var tags=d.tags||[];
  html+='<div class="card"><h3>#️⃣ وسومي</h3>';
  if(!tags.length) html+='<div class="empty">لا وسوم في منشوراتك بعد — أضف #وسم في منشوراتك</div>';
  else html+='<div class="tags">'+tags.map(function(x){return '<a class="tag" href="square.html#tag='+encodeURIComponent(x.tag)+'">#'+esc(x.tag)+'<b>'+fmtNum(x.n)+'</b></a>';}).join('')+'</div>';
  html+='</div>';

  $('wrap').innerHTML=html;
}
api('/api/square/stats/overview').then(render).catch(function(){$('wrap').innerHTML='<div class="empty">⚠️ تعذّر تحميل الإحصائيات، حاول تحديث الصفحة</div>';});
