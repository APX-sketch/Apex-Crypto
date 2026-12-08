// Authenticated reporting is independent of mutation reconciliation readiness.
// All values come from existing persisted requests or the native account service.
export function reportFilters(q){
 const limit=Math.min(100,Math.max(1,parseInt(q.limit,10)||25)),offset=Math.min(1000000,Math.max(0,parseInt(q.offset,10)||0));
 const type=String(q.type||''),currency=String(q.currency||'').toUpperCase();
 if(type&&!['convert','withdraw','transfer'].includes(type))throw Error('bad_report_filter');if(currency&&!/^[A-Z0-9]{2,12}$/.test(currency))throw Error('bad_report_filter');
 function date(v){if(!v)return null;const s=String(v);if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Error('bad_report_filter');const t=Date.parse(s+'T00:00:00Z');if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==s)throw Error('bad_report_filter');return t;}
 const from=date(q.from),end=date(q.to),to=end==null?null:end+86400000;if(from!=null&&to!=null&&from>=to)throw Error('bad_report_filter');return {limit,offset,type,currency,from,to};
}
export function normalizedRequest(r){const operation=typeof r.payload==='string'?JSON.parse(r.payload):r.payload,result=r.result?(typeof r.result==='string'?JSON.parse(r.result):r.result):null;
 if(!operation||typeof operation!=='object')throw Error('invalid_record');return {requestKey:String(r.request_key),userId:String(r.user_id),kind:r.kind,status:r.status,createdAt:Number(r.created_at),updatedAt:Number(r.updated_at||r.created_at),operation,result,source:'wallet_requests'};
}
export function normalizedTransfer(h,id,source='native_futures'){
 const amount=h.credit??h.amount,ts=Number(h.t??h.at??h.createdAt);
 if(!Number.isFinite(Number(amount))||Number(amount)===0||!Number.isFinite(ts)||ts<=0)return null;
 const direction=h.direction||'',currency=String(h.currency||'USDT').toUpperCase();
 return {requestKey:String(h.key||h.id||source+'-'+ts+'-'+direction+'-'+Math.abs(Number(amount))),userId:String(id),kind:'transfer',status:'committed',createdAt:ts,updatedAt:ts,operation:{amount:String(Math.abs(Number(amount))),currency,direction,note:String(h.note||''),counterparty:String(h.counterparty||'')},result:{netAmount:String(Math.abs(Number(amount))),...(h.fee!=null?{fee:String(h.fee),feeCurrency:currency}:{}),status:'completed'},source};
}
export function mergeHistory(rows,f,id){
 const seen=new Set(),result=[];for(const r of rows){if(!r||String(r.userId)!==String(id))continue;if(f.type&&r.kind!==f.type)continue;const o=r.operation||{};if(f.currency&&o.currency!==f.currency&&o.to!==f.currency)continue;if(f.from!=null&&r.createdAt<f.from||f.to!=null&&r.createdAt>=f.to)continue;
  const key=r.kind+':'+r.requestKey;if(seen.has(key))continue;seen.add(key);result.push(r);
 }result.sort((a,b)=>b.createdAt-a.createdAt||String(b.requestKey).localeCompare(String(a.requestKey)));return {operations:result.slice(f.offset,f.offset+f.limit),total:result.length,limit:f.limit,offset:f.offset};
}
export function installWalletHistory(app,{pool,store,requireUser,limiter,bootReady,futures}){
 app.get('/api/wallet/transaction-history',limiter,requireUser,async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  try {const f=reportFilters(req.query),id=String(req.user.id);await bootReady();const rows=[],unavailable=[];let truncated=false;
   if(!f.type||f.type!=='transfer'){
    const where=['user_id=?',"kind IN ('convert','withdraw')"],args=[id];if(f.type){where.push('kind=?');args.push(f.type);}if(f.from!=null){where.push('created_at>=?');args.push(f.from);}if(f.to!=null){where.push('created_at<?');args.push(f.to);}if(f.currency){where.push("(JSON_UNQUOTE(JSON_EXTRACT(payload,'$.currency'))=? OR JSON_UNQUOTE(JSON_EXTRACT(payload,'$.to'))=?)");args.push(f.currency,f.currency);}
    try{const [raw]=await pool.query('SELECT user_id,request_key,kind,status,payload,result,created_at,updated_at FROM apex_wallet_requests WHERE '+where.join(' AND ')+' ORDER BY created_at DESC,request_key DESC LIMIT 5001',args);truncated=raw.length>5000;for(const r of raw.slice(0,5000))rows.push(normalizedRequest(r));}catch(e){console.error('[history-wallet]',e.message);unavailable.push('wallet_requests');}
   }
   if(!f.type||f.type==='transfer'){
    try{let timer;const service=futures();if(!service)throw Error('futures_unavailable');let state;try{state=await Promise.race([service.state(id),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('history_timeout')),8000);})]);}finally{clearTimeout(timer);}
     if(!state||state.ok!==true||state.mode!=='platform')throw Error('invalid_futures_state');
     // Prefer native history entries over duplicate transaction projections.
     const native=(state.history||[]).filter(h=>h.type==='transfer');for(const h of native){const r=normalizedTransfer(h,id);if(r)rows.push(r);}
     if(!native.length)for(const h of state.transactions||[]){if(h.type!=='transfer'&&!['to_spot','to_futures'].includes(h.direction))continue;const r=normalizedTransfer(h,id);if(r)rows.push(r);}
    }catch(e){console.error('[history-futures]',e.message);unavailable.push('native_futures');}
    // Legacy server records, never localStorage records. Do not duplicate native
    // spot/futures projections or classify trade/adjustment entries as transfers.
    try{const old=store.getTransactions(id);if(!Array.isArray(old))throw Error('transactions_invalid');for(const h of old){if(!/^transfer(?:_in|_out)?$/.test(String(h.type)))continue;if(['to_spot','to_futures'].includes(h.direction))continue;const r=normalizedTransfer(h,id,'legacy_server');if(r)rows.push(r);}}catch(e){unavailable.push('legacy_server');}
   }
   if(unavailable.includes('wallet_requests')&&(f.type==='withdraw'||f.type==='convert')||unavailable.length&&!rows.length) return res.status(503).json({ok:false,error:'wallet_history_unavailable'});
   res.json({ok:true,...mergeHistory(rows,f,id),partial:unavailable.length>0,truncated,unavailable,timeZone:'UTC',transferScope:'native_account_retained_history'});
  }catch(e){if(e.message==='bad_report_filter')return res.status(400).json({ok:false,error:e.message});console.error('[wallet-history]',e.message);res.status(503).json({ok:false,error:'wallet_history_unavailable'});}
 });
}
