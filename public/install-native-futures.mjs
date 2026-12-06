// Run this file from the downloaded files folder; project location is the first argument.
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,existsSync} from 'node:fs';import {resolve,dirname,join} from 'node:path';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';
const source=dirname(fileURLToPath(import.meta.url)),target=resolve(process.argv[2]||'.');
if(source===target)throw Error('Put downloaded update files in a separate folder, then pass the project folder.');
if(!existsSync(join(target,'package.json'))||!existsSync(join(target,'server.js')))throw Error('Target must be the existing Apex project root.');
const pkg=JSON.parse(readFileSync(join(target,'package.json'),'utf8'));if(pkg.type!=='module')throw Error('Existing project must use ESM.');
const manifest=JSON.parse(readFileSync(join(source,'native-futures-manifest.json'),'utf8'));
for(const [name,expected] of Object.entries(manifest.files)){const bytes=readFileSync(join(source,name));if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Incomplete or changed download: '+name);}
const oldHTML=readFileSync(join(target,'public','futures.html'),'utf8');const tags=oldHTML.match(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*>\s*<\/script>/gi)||[];
const required=['futures-fix-1.js','i18n.js','lightweight-charts.js','apx-coin.js','futures-fix-2.js','futures-fix-3.js','futures-fix-events.js'];
const selected=required.map(name=>{const tag=tags.find(t=>t.includes(name));if(!tag)throw Error('Missing existing asset reference: '+name);return tag.replace(/\?[^"']*/g,'?v=native-20261206');});
const mappings=[['server.js','server.js'],['futures-engine.js','lib/futures-engine.js'],['futures-service.js','lib/futures-service.js'],['futures-router.js','lib/futures-router.js'],['futures.html','public/futures.html'],...['futures-fix-1.js','futures-fix-2.js','futures-fix-3.js','futures-fix-events.js'].map(n=>[n,'public/'+n])];
const backup=join(target,'native-futures-backup-'+new Date().toISOString().replace(/[:.]/g,'-'));mkdirSync(backup,{recursive:true});
for(const [,dest] of mappings){const p=join(target,dest);if(existsSync(p)){const out=join(backup,dest);mkdirSync(dirname(out),{recursive:true});copyFileSync(p,out);}}
for(const [name,dest] of mappings){const p=join(target,dest);mkdirSync(dirname(p),{recursive:true});if(name==='futures.html'){const h=readFileSync(join(source,name),'utf8');if(!h.includes('<!-- NATIVE_FUTURES_ASSETS -->'))throw Error('HTML asset marker missing');writeFileSync(p,h.replace('<!-- NATIVE_FUTURES_ASSETS -->',selected.join('\n')));}else copyFileSync(join(source,name),p);}
console.log('Installed updated server, three ledger modules, existing-page futures UI and its event files. Code backup created. Database/data backups must be made separately. No database writes or deployment performed.');
