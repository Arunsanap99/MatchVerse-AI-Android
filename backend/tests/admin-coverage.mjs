import {validateConfig} from '../dist/routes/configuration.js';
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
   if(opts.body){const payload=JSON.parse(opts.body);if(uri.endsWith('/configuration'))validateConfig(payload)}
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
   const record={key,rows:0,checked:0,readDetails:0,simulated:0,failures:[],controls:{}};
   results.push(record);
   try{
     const view=await client.loadSection(key,0,'',7,'');
     record.rows=view.rows.length;
     for(const row of view.rows)for(const action of row.actions){
       const {route,method,label}=action;
       record.controls[label]=(record.controls[label]||0)+1;
       try{
         if(!route||!label||!method||!matches(stack,'/'+route,method))throw Error('Missing route');
         record.checked++;
         if(method==='GET'){
           const details=await client.request(route);
           if(!details.title)throw Error('Job details missing title');
           record.readDetails++;
           await new Promise(resolve=>setTimeout(resolve,225));
           continue;
         }
         const body={...action.body};
         if(body.id==='auto')body.id=randomUUID();
         const fields=Object.fromEntries((action.fields||[]).map(k=>{
           const preset=body[k];
           if(preset!=null&&preset!=='')return [k,String(preset)];
           if(k==='ends_at')return [k,new Date(Date.now()+86400000).toISOString()];
           if(k==='starts_at')return [k,new Date().toISOString()];
           if(k==='targets'||k==='coupon'||k==='badge'||k==='benefits')return [k,''];
           if(['priority','duration','amount_minor','discount_percent','trial_days','code','minimum','intervalMinutes'].includes(k))return [k,'100'];
           if(k==='plan')return [k,'free'];
           return [k,'local-check'];
         }));
         if(!(await client.execute({...action,body},fields)).simulated)throw Error('Unexpected transport');
         record.simulated++;
       }catch(e){record.failures.push({label,error:e.message.slice(0,100)})}
     }
   }catch(e){record.failures.push({error:e.message.slice(0,120)})}
   console.log(key,record.rows,record.checked,record.simulated,record.failures.length,record.failures.slice(0,2));
 }
 for(const [method,path] of [['GET','scans/control'],['GET','scans/logs'],['POST','scans/start'],['POST','scans/retry'],['POST','scans/stop'],['POST','scans/revalidate'],['GET','hiredoor/status'],['POST','hiredoor/start'],['POST','hiredoor/stop'],['POST','hiredoor/resume'],['GET','configuration/changes']]){
   if(!matches(stack,'/'+path,method))missing.push(path);
 }
 console.log('sections',results.length,'action instances',results.reduce((n,r)=>n+r.checked,0),'intercepted',simulations,'missing',missing);
 writeFileSync('../artifacts/admin-coverage.json',JSON.stringify({results,missing,simulations},null,2));
 if(results.some(r=>r.failures.length)||missing.length||results.length!==21)process.exitCode=1;
}finally{server.close()}
