import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const source=fs.readFileSync(new URL('./api-config.js',import.meta.url),'utf8');
function fixture(local=true){
 const nodes=new Map(),bodyChildren=[],listeners={};
 function element(id=''){const cls=new Set();return {id,value:'',disabled:false,textContent:'',style:{},children:[],attrs:{},events:{},classList:{add:(...v)=>v.forEach(x=>cls.add(x)),remove:(...v)=>v.forEach(x=>cls.delete(x)),toggle(x,on){if(on)cls.add(x);else cls.delete(x);},contains:x=>cls.has(x)},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},append(...v){this.children.push(...v);},addEventListener(k,fn){this.events[k]=fn;},showModal(){this.open=true;},close(){this.open=false;},remove(){const i=bodyChildren.indexOf(this);if(i>=0)bodyChildren.splice(i,1);}};}
 for(const id of ['email','pass','submitBtn','fldPass','passErr','otpResend'])nodes.set(id,element(id));
 nodes.get('email').value='USER@example.test';nodes.get('pass').value=' example-password ';
 let next={status:200,body:{ok:true,otpRequired:true,email:'user@example.test',devCode:'123456',expiresInSec:59}},calls=[],messages=[],finished=[];
 const document={readyState:'loading',getElementById:id=>nodes.get(id),createElement:()=>element(),body:{appendChild:n=>bodyChildren.push(n)},addEventListener:(name,fn)=>{(listeners[name]??=[]).push(fn);}};
 const origin=local?'http://localhost:3000':'https://apex-crypto-1.onrender.com';
 const context={document,location:{origin,hostname:local?'localhost':'apex-crypto-1.onrender.com',protocol:local?'http:':'https:',pathname:'/login.html'},URL,Request:class Request{},AbortController,Event:class Event{},console,localStorage:{getItem:()=>null,setItem(){}},setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},Date,addEventListener(){},EMAIL_OK:'',OTP_EMAIL:'user@example.test',OTP_LOCK_UNTIL:0,OTP_MAX_TRIES:3,showMsg:(text,type)=>messages.push({text,type}),otpHideCard(){},otpShowCard(v){context.shown=v;},fillOtpCode(){context.filled=true;},openOtpScreen(email){context.OTP_EMAIL=email;},otpStartTimer(){},otpUnlockInputs(){},otpPaintTries(){},otpFocusFirst(){},otpLock(){},otpBack(){},finishLogin:d=>finished.push(d),fetch:async (url,opt)=>{calls.push({url:String(url),opt});if(String(url).includes('/api/health'))return {ok:false};return {status:next.status,ok:next.status<400,json:async()=>next.body};}};
 context.window=context;vm.createContext(context);vm.runInContext(source,context);for(const fn of listeners.DOMContentLoaded||[])fn();
 return {c:context,nodes,calls,messages,finished,bodyChildren,set:(value)=>next=value};
}
let f=fixture();await f.c.doLogin();let request=f.calls.find(x=>x.url.endsWith('/api/auth/login'));assert.equal(request.url,'http://localhost:3000/api/auth/login');assert.equal(JSON.parse(request.opt.body).password,' example-password ');assert.equal(f.bodyChildren.length,1);assert(f.bodyChildren[0].children.some(x=>x.textContent==='123456'));assert.equal(f.finished.length,0,'OTP still required');
f.bodyChildren[0].children.find(x=>x.textContent==='تعبئة الرمز').events.click();assert.equal(f.c.shown,'123456');assert.equal(f.c.filled,true);assert.equal(f.bodyChildren.length,0);
await f.c.doResend();request=f.calls.find(x=>x.url.endsWith('/api/auth/login/resend-otp'));assert.equal(JSON.parse(request.opt.body).password,' example-password ');
f.set({status:503,body:{error:'mail_unavailable'}});await f.c.doLogin();assert(f.messages.at(-1).text.includes('إرسال البريد'));assert.equal(f.nodes.get('fldPass').classList.contains('bad'),false);
f.set({status:503,body:{error:'otp_storage_unavailable'}});await f.c.doLogin();assert(f.messages.at(-1).text.includes('تخزين'));assert.equal(f.nodes.get('fldPass').classList.contains('bad'),false);
f.set({status:401,body:{error:'invalid_credentials'}});await f.c.doLogin();assert.equal(f.nodes.get('fldPass').classList.contains('bad'),true);
f.set({status:200,body:{ok:true,token:'test-token-not-a-real-session',user:{id:'test'}}});await f.c.doLogin();assert.equal(f.finished.length,1);
let cloud=fixture(false);await cloud.c.doLogin();assert.equal(cloud.bodyChildren.length,0,'never display a code on deployed pages');assert(cloud.calls.some(x=>x.url==='https://apex-crypto-1.onrender.com/api/auth/login'));
let malformed=fixture();malformed.set({status:200,body:{ok:true,otpRequired:true,devCode:'<img>'}});await malformed.c.doLogin();assert.equal(malformed.bodyChildren.length,0);
await new Promise(r=>setImmediate(r));assert(!f.calls.some(x=>x.url.startsWith('https://apex-crypto-1.onrender.com')),'local health failures must not switch to cloud');
console.log(JSON.stringify({passed:true,tests:['local requests stay local including failed health check','popup only on localhost with six-digit devCode','no token before verification','resend includes password','password preserved exactly','503 mail/storage not mislabelled wrong-password','401 credentials visibly rejected','production code display denied','malformed code rejected','existing finishLogin retained']},null,2));
