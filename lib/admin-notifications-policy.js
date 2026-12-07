// Admin inbox retention. Financial records and other alert channels are untouched.
export const ADMIN_NOTIFICATION_TTL = 30 * 24 * 60 * 60 * 1000;
export function notificationTime(n) {
  const value=n?.receivedAt ?? n?.t ?? n?.time ?? n?.createdAt ?? n?.created_at ?? n?.timestamp;
  if(value==null||value==='')return NaN;
  const numeric=Number(value);
  if(Number.isFinite(numeric)&&numeric>0)return numeric<1e11?numeric*1000:numeric;
  return Date.parse(String(value));
}
export function adminInbox(rows, now=Date.now()) {
  return (Array.isArray(rows)?rows:[]).filter(n=>n?.kind==='admin'&&Number.isFinite(notificationTime(n))&&notificationTime(n)+ADMIN_NOTIFICATION_TTL>now)
    .map(n=>({...n,receivedAt:notificationTime(n),expiresAt:notificationTime(n)+ADMIN_NOTIFICATION_TTL}))
    .sort((a,b)=>b.receivedAt-a.receivedAt);
}
// getNotifications may return sorted copies. Remove the corresponding stored
// objects from the JSON ledger rather than splicing only a response array.
export function pruneExpiredAdminNotifications(store,now=Date.now()) {
  const users=store?.db?.users;
  if(!store?.db||!users)return 0;
  const userList=Array.isArray(users)?users:Object.values(users);
  const targets=new Set(),signatures=new Set();
  const signature=n=>n&&n.kind==='admin'&&n.id!=null?JSON.stringify([String(n.id),n.kind,notificationTime(n),n.title??'',n.body??n.text??n.message??'']):null;
  for(const user of userList){
    const list=store.getNotifications(user.id)||[];
    for(const n of list){const t=notificationTime(n);if(n?.kind==='admin'&&Number.isFinite(t)&&t+ADMIN_NOTIFICATION_TTL<=now){targets.add(n);const key=signature(n);if(key)signatures.add(key);}}
  }
  if(!targets.size)return 0;
  const seen=new WeakSet();let removed=0;
  const matches=n=>n&&typeof n==='object'&&(targets.has(n)||(n.kind==='admin'&&signatures.has(signature(n))));
  function visit(container){
    if(!container||typeof container!=='object'||seen.has(container))return;
    seen.add(container);
    if(Array.isArray(container)){
      for(let i=container.length-1;i>=0;i--){if(matches(container[i])){container.splice(i,1);removed++;}else visit(container[i]);}
    }else for(const key of Object.keys(container)){if(matches(container[key])){delete container[key];removed++;}else visit(container[key]);}
  }
  visit(store.db);return removed;
}
