import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import ts from 'typescript';
import {createApp} from '../dist/app.js';
import {createAdminRouter} from '../dist/routes/admin.routes.js';
const token=randomUUID(),id=randomUUID();
process.env.MV_OWNER_ID=id;
const app=createApp({tokenVerifier:async t=>t===token?{id,role:'admin',email:null,fullName:null}:null});
const server=app.listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
try {
 const code=readFileSync('../MatchVerse/src/lib/adminNative.ts','utf8').replace("import { getAccessToken } from './supabase';","const getAccessToken=async()=>"+JSON.stringify(token)+";").replace("await fetch(base +","await localRead(base +");
 if(!code.includes('await localRead(base +') || /\bfetch\s*\(/.test(code))throw Error('Test transport injection failed');
 const js=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const client={};
 process.env.EXPO_PUBLIC_ADMIN_API='https://admin.test';
 let simulations=0;
 const localRead=(uri,opts)=>{if(!uri.startsWith('https://admin.test/api/v1/admin/'))throw Error('read-only test');
 if(opts.method!=='GET'){
   // Validate dispatch without sending any mutation to Express or Supabase.
   if(!matches(stack,uri.slice('https://admin.test/api/v1/admin'.length),opts.method))throw Error('Missing mutation route');
   if(opts.body)JSON.parse(opts.body);
   simulations++;
   return Promise.resolve(Response.json({simulated:true}));
 }
 return fetch(uri.replace('https://admin.test','http://127.0.0.1:'+server.address().port),opts)};
 new Function('exports','localRead',js)(client,localRead);
 const stack=createAdminRouter().stack;
 function matches(layers,url,method){
   for(const layer of layers){
     const hit=layer.match(url);if(!hit) continue;
     if(layer.route?.methods[method.toLowerCase()])return true;
     if(layer.handle.stack&&matches(layer.handle.stack,url.slice(hit.path.length)||'/',method))return true;
   }
   return false;
 }
 const results=[],missing=[];
 for(const [key] of client.sections){
  try{const section=await client.loadSection(key,0,'',7,'');const buttons=section.rows.flatMap(r=>r.actions);
  for(const a of buttons)if(!a.route||!a.label||!a.method||!matches(stack,'/'+a.route,a.method))missing.push([key,a.label.split(' ')[0],a.method]);
  for (const a of buttons) {
    const fields=Object.fromEntries((a.fields||[]).map(k=>[k,String(a.body?.[k] ?? (['code','minimum','priority','duration','gap_threshold','amount_minor','discount_percent','trial_days','minutes'].includes(k)?'1':k.endsWith('_at')?'':'test-only'))]));
    const input={...a,body:{...a.body}};
    if(input.body.id==='auto')input.body.id=randomUUID();
    const result=await client.execute(input,fields);
    if(!result.simulated)throw Error('Expected simulated mutation');
  }
  results.push({key,rows:section.rows.length,actions:buttons.length});
  }catch(e){console.log('FAIL',key,e.message.slice(0,100))}
 }
 for(const path of ['scans/start','scans/stop','scans/retry','scans/revalidate','hiredoor/status','scans/control','scans/logs'])if(!matches(stack,'/'+path,/status|control|logs/.test(path)?'GET':'POST'))missing.push(path);
 for(const filter of ['ready','disabled','blocked','failed'])console.log(filter,(await client.loadSection('sources',0,'',7,filter)).rows.length);
 console.log('Simulated dispatches',simulations);
 if(missing.length || results.length!==client.sections.length)process.exitCode=1;
 console.log(results.length,results.reduce((n,x)=>n+x.actions,0),missing.length,missing.slice(0,5));
 writeFileSync('../artifacts/0044-admin.json',JSON.stringify({results,missing,simulations},null,2));
}finally{server.close()}
