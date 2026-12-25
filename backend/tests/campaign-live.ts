import express from 'express';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {content} from '../src/routes/content.js';
import {createAuthMiddleware,requireAdmin} from '../src/middleware/auth.js';
import {getSupabaseAdminClient,getSupabasePublicClient} from '../src/lib/supabase.js';
import {once} from 'node:events';
async function main(){
const db=getSupabaseAdminClient()!,pub=getSupabasePublicClient();
const app=express(),id=randomUUID(),admin=randomUUID(),candidate=randomUUID();
app.use(express.json({limit:'1mb'}),createAuthMiddleware(async token=>token===admin||token===candidate?{id,email:null,fullName:null,role:token===admin?'admin':'candidate'}:null),requireAdmin,content);
const server=app.listen(0,'127.0.0.1');
await once(server,'listening');
const addr=server.address();if(!addr||typeof addr==='string')throw Error();
const base='http://127.0.0.1:'+addr.port;
const path='/promotions/'+id;
let image_path='',created=false;
async function request(method:string,url:string,status:number,body?:unknown,token=admin){
const res=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
assert.equal(res.status,status,method+' '+url+' returned '+res.status);return res.json() as Promise<any>;
}
try{
await request('GET','/',401,null,'');await request('DELETE',path,403,null,candidate);
console.log('PASS middleware 401/403 (fixture roles)');
const brand=await pub.from('promotions').select('*').eq('creative','skillverse').single();
assert.equal(brand.data?.placements.length,4);
assert.equal(brand.data.destination,'https://skillverse.web.app');
const data='data:image/png;base64,'+readFileSync('../MatchVerse/assets/hero/workspace.png').toString('base64');
await request('POST','/media',400,{data:'data:image/png;base64,YWJj'});
image_path=(await request('POST','/media',201,{data})).image_path;
assert.ok(image_path);
const body={title:'Campaign QA '+id,body:'Hidden test',cta:'Explore',destination:'https://example.com',enabled:false,creative:'custom',priority:1,duration:4,image_path,placements:['home'],starts_at:new Date(Date.now()+86400000).toISOString(),ends_at:null};
for(const bad of [{destination:'javascript:alert(1)'},{creative:'skillverse'},{duration:1},{placements:[]}] )await request('PUT',path,400,{...body,...bad});
await request('PUT',path,200,body);created=true;
await request('PUT',path,200,{...body,priority:99,enabled:true});
const row=(await request('GET','/',200)).promos.find((p:any)=>p.id===id);
assert.equal(row.priority,99);assert.equal((await fetch(row.preview)).status,200);
const hidden=await pub.from('promotions').select('id').eq('id',id);
assert.deepEqual(hidden.data,[]);
if(process.env.CAMPAIGN_UI==='1'){
const {chromium}=await import('playwright');
const esbuild=await import('../../admin/node_modules/esbuild/lib/main.js');
const result=await esbuild.build({stdin:{contents:"import React from 'react';import {createRoot} from 'react-dom/client';import {Content} from './src/Content';createRoot(document.body).render(<Content/>);",resolveDir:process.cwd()+'/../admin',loader:'tsx'},jsx:'automatic',loader:{'.css':'empty'},bundle:true,write:false,define:{'import.meta.env':JSON.stringify({VITE_API_BASE_URL:base})}});
const browser=await chromium.launch({channel:'msedge'});
try{
const p=await browser.newPage();
await p.route(base+'/**',async route=>{
if(route.request().url()===base+'/')return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
const u=new URL(route.request().url());
if(!u.pathname.startsWith('/api/v1/admin/content/'))return route.abort();
const dest=base+u.pathname.slice('/api/v1/admin/content'.length)+u.search;
if(route.request().method()!=='GET'&&dest!==base+path)return route.abort();
await route.continue({url:dest,headers:{...route.request().headers(),authorization:'Bearer '+admin}});
});
await p.goto(base+'/');await p.addScriptTag({content:result.outputFiles[0].text});
const details=p.locator('details').filter({hasText:body.title});
await details.locator('summary').click();
await details.locator('input[name="priority"]').fill('77');
await details.locator('input[name="enabled"]').uncheck();
await details.getByText('Update banner').click();
await details.locator('summary').filter({hasText:'Disabled'}).waitFor();
assert.equal((await db.from('promotions').select('priority').eq('id',id).single()).data?.priority,77);
console.log('PASS rendered admin edit persisted via HTTP');
}finally{await browser.close()}
}
await request('PUT',path,200,body);
await request('DELETE',path,200);created=false;
console.log('PASS live upload, persistence, update, scheduled RLS, disable, delete');
}finally{
server.close();
if(created)assert.equal((await db.from('promotions').delete().eq('id',id)).error,null);
if(image_path)assert.equal((await db.storage.from('campaign-media').remove([image_path])).error,null);
}}
main().catch(e=>{console.error(e.name,e.message?.slice(0,120));process.exitCode=1});