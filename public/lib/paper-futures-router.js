import express from 'express';
import rateLimit from 'express-rate-limit';
import {PaperFuturesEngine,encode,decode} from './paper-futures-engine.js';
import {mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {dirname} from 'node:path';
export function createPaperFuturesRouter({file,authenticate,proxy,pool,engine:provided}){
 const flights=new Map();
 async function reference(sym){
  if(flights.has(sym))return flights.get(sym);
  const work=(async()=>{
   const path='/api/v3/ticker/price',qs=new URLSearchParams({symbol:sym}).toString(),key=path+'?'+qs;
   let hit=proxy.cache.get(key);
   if(!hit||Date.now()-hit.at>1500){await proxy._refresh(key,path,qs);hit=proxy.cache.get(key);}
   const price=hit?.data?.price;if(price==null||!hit||Date.now()-hit.at>5000)throw Error('market_unavailable');
   return {price:String(price),at:hit.at,source:'public_spot_reference_paper_only'};
  })().finally(()=>flights.delete(sym));flights.set(sym,work);return work;
 }
 // A dedicated DB key, NOT the periodic legacy-file snapshot, is the paper source of truth.
 const databaseKey='apx_paper_futures_v1';
 const persist=pool?async users=>{
  const content=encode({version:1,users});
  await pool.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',[databaseKey,content,Date.now()]);
  // Best-effort local backup only AFTER database acknowledgement; DB remains authoritative.
  try{mkdirSync(dirname(file),{recursive:true});writeFileSync(file+'.next',content,{mode:0o600});renameSync(file+'.next',file);}catch(e){console.warn('[paper-backup]',e.message);}
 }:undefined;
 const engine=provided||new PaperFuturesEngine({file:pool?undefined:file,quote:reference,persist});
 let readyError=null;
 async function syncDatabase(){
  const [rows]=await pool.query('SELECT v FROM kv_store WHERE k=?',[databaseKey]);
  if(!rows.length){engine.users={};return;}
  const saved=decode(rows[0].v);if(saved.version!==1||!saved.users||typeof saved.users!=='object')throw Error('invalid_paper_ledger');for(const u of Object.values(saved.users))engine.validate(u);engine.users=saved.users;
 }
 if(pool)engine.synchronize=syncDatabase;
 const ready=pool?(async()=>{
  await pool.query('CREATE TABLE IF NOT EXISTS kv_store (k VARCHAR(190) PRIMARY KEY,v LONGTEXT,updated_at BIGINT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  await syncDatabase();
 })().catch(e=>{readyError=e;console.error('[paper-database-init]',e.message);}):Promise.resolve();
 const router=express.Router();router.use(authenticate);router.use(async(req,res,next)=>{await ready;if(readyError)return res.status(503).json({ok:false,error:'paper_storage_unavailable'});next();});router.use((req,res,next)=>{res.setHeader('Cache-Control','no-store');if(req.user.frozen)return res.status(403).json({ok:false,error:'account_frozen'});next();});
 const writes=rateLimit({windowMs:60000,max:30,standardHeaders:true,legacyHeaders:false,message:{ok:false,error:'too_many_requests'}});
 router.get('/state',async(req,res)=>{try{res.json(await engine.state(req.user.id));}catch(e){console.error('[paper-state]',e.message);res.status(503).json({ok:false,error:'paper_state_unavailable'});}});
 router.post('/operation',writes,async(req,res)=>{try{res.json(await engine.operation(req.user.id,req.body));}catch(e){const code=e.message;const known=['invalid_number','bad_request','idempotency_key_required','idempotency_conflict','state_conflict','bad_action','unsupported_symbol','position_not_found','position_already_settled','bad_amount','bad_direction','insufficient_balance','bad_order','position_limit','size_too_small','bad_margin','bad_limit','order_not_found','bad_close_fraction','bad_leverage','unsafe_leverage','bad_take_profit','bad_stop_loss','market_unavailable'];res.status(code==='market_unavailable'?503:known.includes(code)?409:503).json({ok:false,error:known.includes(code)?code:'paper_storage_unavailable'});}});
 let working=false;const timer=setInterval(async()=>{if(working)return;working=true;try{await ready;if(!readyError)await engine.tick();}catch(e){console.error('[paper-tick]',e.message);}finally{working=false;}},3000);timer.unref();
 router.stop=()=>clearInterval(timer);return router;
}
