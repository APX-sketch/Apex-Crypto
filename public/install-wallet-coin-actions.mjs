import {readFileSync,writeFileSync,copyFileSync,existsSync,mkdirSync} from 'node:fs';import {resolve,dirname,join} from 'node:path';import {fileURLToPath} from 'node:url';
const source=dirname(fileURLToPath(import.meta.url));const root=resolve(process.argv[2]||'.');const publicDir=existsSync(join(root,'public','wallet.html'))?join(root,'public'):root;
const addon=readFileSync(join(source,'wallet-coin-actions.js'),'utf8');
const pages=['wallet.html','convert.html','withdraw.html'];const prepared=[];
for(const name of pages){const path=join(publicDir,name);if(!existsSync(path))throw Error('Missing page: '+name);let content=readFileSync(path,'utf8');if(!/<\/body>/i.test(content))throw Error('Missing closing body: '+name);
 if(name==='convert.html'){
  const before="if(!PX[fromC]&&fromC!=='USDT')fromC='USDT';";
  const after="if(!PX[fromC]&&fromC!=='USDT'&&fromC!==window.APEX_WALLET_SOURCE)fromC='USDT';";
  if(content.includes(before))content=content.replace(before,after);
  else if(!content.includes(after))throw Error('Convert page differs from supplied version; no files changed.');
 }
 if(!content.includes('wallet-coin-actions.js')){
  // Attach an external application asset to the existing user-owned page.
  const tag=['<','script src="wallet-coin-actions.js?v=coin-actions-1">','<','/script>'].join('');
  content=content.replace(/<\/body>/i,tag+'\n</body>');
 }
 prepared.push({name,path,content});
}
const backup=join(publicDir,'wallet-coin-backup-'+new Date().toISOString().replace(/[:.]/g,'-'));mkdirSync(backup,{recursive:true});
for(const p of prepared)copyFileSync(p.path,join(backup,p.name));
const destination=join(publicDir,'wallet-coin-actions.js');if(existsSync(destination))copyFileSync(destination,join(backup,'wallet-coin-actions.js'));
for(const p of prepared)writeFileSync(p.path,p.content);writeFileSync(destination,addon);
console.log('Wallet currency options installed on wallet/convert/withdraw. Existing pages backed up. No server, balance, session or financial endpoint changes.');
