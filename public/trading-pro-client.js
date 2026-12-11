/* Theme-aware chart surfaces, pair logos, and account details inside Buy/Sell only. */
(function(){'use strict';
function logo(holder,base){if(!holder||holder.dataset.base===base)return;holder.dataset.base=base;holder.replaceChildren();const img=document.createElement('img');img.alt='شعار '+base;img.decoding='async';img.src=base==='APX'?'icon.svg':((typeof tradingLogoSources!=='undefined'&&tradingLogoSources[base]?.[0])||('https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/'+base.toLowerCase()+'.png'));img.addEventListener('error',()=>img.remove(),{once:true});holder.append(img);}
function refresh(){const base=typeof cur!=='undefined'?cur.b:'BTC';logo(document.getElementById('pairLogo'),base);logo(document.getElementById('sheetPairLogo'),base);}
function apply(){const light=document.documentElement.getAttribute('data-theme')==='light',style=getComputedStyle(document.documentElement),bg=style.getPropertyValue('--card').trim(),txt=style.getPropertyValue('--mut').trim(),grid=style.getPropertyValue('--line').trim(),green=style.getPropertyValue('--green').trim(),red=style.getPropertyValue('--red').trim();
 for(const c of [typeof lwChart!=='undefined'?lwChart:null,typeof volChart!=='undefined'?volChart:null,typeof rsiChart!=='undefined'?rsiChart:null])if(c)c.applyOptions({layout:{background:{type:'solid',color:bg},textColor:txt},grid:{vertLines:{color:grid},horzLines:{color:grid}},rightPriceScale:{borderColor:grid},timeScale:{borderColor:grid},crosshair:{vertLine:{color:light?'#72849b':'#7d8ea5',labelBackgroundColor:light?'#354b64':'#344960'},horzLine:{color:light?'#72849b':'#7d8ea5',labelBackgroundColor:light?'#354b64':'#344960'}}});
 if(typeof candleSeries!=='undefined'&&candleSeries)candleSeries.applyOptions({upColor:green,downColor:red,borderUpColor:green,borderDownColor:red,wickUpColor:green,wickDownColor:red});
 const theme=document.getElementById('proTheme');if(theme){theme.setAttribute('aria-label',light?'تفعيل الوضع الداكن':'تفعيل الوضع الفاتح');theme.title=theme.getAttribute('aria-label');}
}
function init(){refresh();document.getElementById('proTheme')?.addEventListener('click',()=>{if(window.APEX_I18N?.toggleTheme)APEX_I18N.toggleTheme();else{const light=document.documentElement.getAttribute('data-theme')!=='light';document.documentElement.setAttribute('data-theme',light?'light':'dark');localStorage.setItem('apex_theme',light?'light':'dark');window.dispatchEvent(new CustomEvent('apextheme',{detail:{mode:light?'light':'dark'}}));}apply();});
 const pair=document.getElementById('pairName');if(pair)new MutationObserver(refresh).observe(pair,{childList:true,subtree:true,characterData:true});
 const originalTheme=typeof apxChartTheme==='function'?apxChartTheme:null;if(originalTheme)window.apxChartTheme=function(mode){originalTheme(mode);apply();};
 window.addEventListener('apextheme',()=>setTimeout(apply,0));new MutationObserver(()=>setTimeout(apply,0)).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
 // Existing menu entries now open the very same account panels inside the Buy/Sell sheet.
 if(typeof openOrders==='function')window.openOrders=function(){openSheet('buy');if(document.getElementById('sheet')?.classList.contains('on'))obTab('pend');};
 if(typeof openBal==='function')window.openBal=function(){openSheet('buy');if(document.getElementById('sheet')?.classList.contains('on')){obTab('bal');if(typeof pullWallet==='function')pullWallet().then(()=>{if(typeof renderSheetLists==='function')renderSheetLists();}).catch(()=>{});}};
 let current=null;apply();setInterval(()=>{const c=typeof lwChart!=='undefined'?lwChart:null;if(c&&c!==current){current=c;apply();}refresh();},400);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
