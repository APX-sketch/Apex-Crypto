// Run from your project: node apply-trading-ai.cjs public
// Replaces only the existing assistant block; no changes to balances/auth/order code.
const fs=require('node:fs');const path=require('node:path');
const dir=path.resolve(process.argv[2]||'public');
const start='/* ===== مساعد APX الذكي:';const end='/* ===== (2) شريط المؤشرات ===== */';
const replacement=fs.readFileSync(path.join(__dirname,'trading-ai-client.js'),'utf8');
const targets=['trading.html','trading-inline-3.js'].map(n=>path.join(dir,n)).filter(p=>fs.existsSync(p));
if(!targets.some(p=>path.basename(p)==='trading.html'))throw Error('trading.html not found in the selected public directory.');
const plans=targets.map(file=>{const old=fs.readFileSync(file,'utf8');const a=old.indexOf(start),b=old.indexOf(end,a);if(a<0||b<a)throw Error('Assistant markers not found in '+path.basename(file));const content=old.slice(0,a)+replacement+old.slice(b);return {file,old,content};});
if(process.argv.includes('--check')){for(const p of plans)console.log('Ready: '+path.basename(p.file));process.exit(0);}
for(const p of plans){const backup=p.file+'.before-ai';if(fs.existsSync(backup))throw Error('Backup already exists. Review it before applying again: '+path.basename(backup));}
for(const p of plans){fs.writeFileSync(p.file+'.before-ai',p.old,{flag:'wx'});fs.writeFileSync(p.file,p.content);console.log('Updated assistant only: '+path.basename(p.file));}
console.log('Server module installation is separate; follow the supplied guide.');
