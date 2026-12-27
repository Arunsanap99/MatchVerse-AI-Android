import {build} from 'esbuild';
import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validateConfig} from '../dist/routes/configuration.js';
import {createApp} from '../dist/app.js';
const root=resolve('../MatchVerse'), output=resolve('../artifacts');
const token=randomUUID(),id=randomUUID();
process.env.MV_OWNER_ID=id;
const versions=[];let sandboxCalls=0;
const flow=process.argv.includes('--catalog');
const stubs = {
  '@react-native-async-storage/async-storage':"export default {getItem:async()=>null,setItem:async()=>{}}",
  '@react-native-community/datetimepicker':'export const DateTimePickerAndroid={}',
  '@/components/mv/QrPaymentModal': 'export const QrPaymentModal=()=>null',
'expo-router':`import React from 'react';
export const router={push:p=>window.go(p),replace:p=>window.go(p),canGoBack:()=>true,back:()=>window.go('/admin')};
export function useFocusEffect(cb){React.useEffect(cb,[cb])}
export function useLocalSearchParams(){return {section:window.section,filter:window.initialFilter}}`,
'react-native-safe-area-context':"export {View as SafeAreaView} from 'react-native'",
  '@/providers/AuthProvider':"export const useAuth=()=>({user:{id:'test'}})",
  '@/lib/adminAccess':"export const isVerifiedAdmin=async()=>true",
  '@/lib/supabase':"export const getAccessToken=async()=> 'test';export const getSupabaseClient=()=>({channel(){const handlers=window.handlers={};return {on(_,f,cb){handlers[f.table]=cb;return this},subscribe(cb){cb('CLOSED')}}},removeChannel(){}}),isSupabaseConfigured=true"
};
const bundle=await build({absWorkingDir:root,write:false,bundle:true,jsx:'automatic',platform:'browser',
 define:{'process.env.EXPO_PUBLIC_API_BASE_URL':'"https://admin.test"','process.env.NODE_ENV':'"production"','process.env.EXPO_PUBLIC_ADMIN_API':'"https://admin.test"',__DEV__:'false'},
 alias:{'react-native':resolve(root,'node_modules/react-native-web/dist'),'lucide-react-native':resolve('../admin/node_modules/lucide-react/dist/esm/lucide-react.js'),react:resolve(root,'node_modules/react')},
 plugins:[{name:'local-fixtures',setup(b){
 b.onResolve({filter:/.*/},args=>{let name=args.path==='./supabase'?'@/lib/supabase':args.path;if(Object.hasOwn(stubs,name))return {path:name,namespace:'stub'}});
 b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],resolveDir:root}));
 }}],
 stdin:{resolveDir:root,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Admin from './src/app/admin';import {sections} from './src/lib/adminNative';
 import {ConfigProvider,PublishedCards} from './src/providers/ConfigProvider';
 const root=createRoot(document.getElementById('root'));window.sections=sections;
 window.go=p=>{const [path,q]=p.split('?');window.section=path.split('/')[2];window.initialFilter=new URLSearchParams(q).get('filter');root.render(<Admin key={p}/>)};if(location.search==='?candidate')root.render(<ConfigProvider><PublishedCards slot="plans"/><PublishedCards slot="home"/></ConfigProvider>);else window.go('/admin');`}});
const app=createApp({tokenVerifier:async t=>t===token?{id,role:'admin',email:null,fullName:null}:null});
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:390,height:844}});
page.setDefaultTimeout(25000);
let configReads=0;const errors=[],writes=[],bad=[],seen=new Set();let simulated=null, registry=[],catalog=[];
page.on('pageerror',err=>{errors.push(err.message.slice(0,100));console.log('UI error',errors.at(-1))});
const fonts=[400,600,700].map(w=>'@font-face{font-family:MV'+w+';src:url(data:font/ttf;base64,'+readFileSync(resolve(root,'assets/fonts/PlusJakartaSans_'+w+(w===400?'Regular':w===600?'SemiBold':'Bold')+'.ttf')).toString('base64')+')}').join('');
await page.route('**/*',async route=>{
 const req=route.request(),u=new URL(req.url());
 if(u.origin!=='https://admin.test')return route.abort();
 if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><style>body,#root{height:100vh;margin:0;display:flex;flex-direction:column}'+fonts+'</style><div id="root"></div>'});
 if(u.pathname.startsWith('/api/v1/razorpay/')){
   if(req.method()!=='GET')throw Error('Unexpected checkout write');
   sandboxCalls++;
   return route.fulfill({status:403,json:{error:'Test account required'}});
 }
 if(!u.pathname.startsWith('/api/v1/admin/'))return route.abort();
 const path=u.pathname.slice(14);if(path==='configuration')configReads++;
 if(flow&&path==='configuration'){
   if(req.method()==='GET')return route.fulfill({json:{items:versions}});
   const row=validateConfig(req.postDataJSON());
   if(row.version!==(versions.find(v=>v.key===row.key)?.version||0))return route.fulfill({status:409,json:{}});
   versions.unshift({...row,version:row.version+1,created_at:new Date().toISOString()});
   return route.fulfill({json:{state:row.state}});
 }
 if(req.method()!=='GET'){
  writes.push([path,req.method()]);console.log('simulated',path);
  if(path==='scans/start')simulated={phase:'running',completed:0,total:1,failed:[],stop_requested:false};
  if(path==='scans/stop')simulated={phase:'partial',completed:1,total:1,failed:['greenhouse'],stop_requested:false};
  if(path==='scans/retry')simulated={phase:'idle',completed:0,total:0,failed:[],stop_requested:false};
  return route.fulfill({json:{simulated:true,state:'Simulated'}});
 }
 if(simulated&&path==='scans/control')return route.fulfill({json:simulated});
 try{
 const r=await fetch('http://127.0.0.1:'+server.address().port+u.pathname+u.search,{headers:{authorization:'Bearer '+token}});
 if(!r.ok)bad.push([path,r.status]);seen.add(path);
 const body=await r.text();
 if(path==='reports'&&r.ok){
   const missing=JSON.parse(body).items.filter(item=>!Number.isFinite(item.count)).map(item=>item.label);
   console.log('Reports',u.search,'missing counts',missing);
   if(missing.length)bad.push(['missing metrics',...missing]);
 }
 if(path==='sources')registry=JSON.parse(body).items;
 if(path==='jobs'&&u.searchParams.get('status')==='published'&&JSON.parse(body).items.some(job=>job.status!=='published'))throw Error('Published filter mismatch');
 if(path==='catalog')catalog=JSON.parse(body).items;
 return route.fulfill({status:r.status,contentType:'application/json',body});
 }catch{return route.abort()}
});
const label=t=>page.getByLabel(t,{exact:true}).first();
const txt=t=>page.getByText(t,{exact:true}).first();
const wait=t=>txt(t).waitFor({state:'visible'});
const click=t=>txt(t).click();
const snap=async name=>{await page.waitForTimeout(350);await page.screenshot({path:resolve(output,name+'.png')})};
try{
await page.goto('https://admin.test/');await page.addScriptTag({content:bundle.outputFiles[0].text});
await page.getByText('Job scanning',{exact:true}).first().waitFor();
const dest=resolve(output,'admin-redesign');(await import('node:fs')).mkdirSync(dest,{recursive:true});
const entries=[['home','Dashboard',''],...await page.evaluate(()=>window.sections.map(([key,title,,group])=>[key,title,group]))];
for(const [key,title] of entries){if(key!=='home')await page.evaluate(k=>window.go('/admin/'+k),key);await page.waitForTimeout(1800);
for(const width of [320,390]){await page.setViewportSize({width,height:844});await page.waitForTimeout(180);if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('Overflow '+key);await page.screenshot({path:resolve(dest,key+'-'+width+'.png')})}console.log('Captured',key)}
const {writeFileSync}=await import('node:fs');writeFileSync(resolve(output,'MatchVerse-Admin-preview.html'),'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MatchVerse Admin</title><style>*{box-sizing:border-box}body{font:16px system-ui;background:#eff4ef;color:#153738;margin:auto;max-width:1400px;padding:24px}header{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}input{padding:12px;border:1px solid #c5d7cb;border-radius:8px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:18px}article{background:white;border:1px solid #d6dfda;border-radius:12px;overflow:hidden}h2,small{margin:10px 16px;display:block}h2{font-size:18px}img{display:block;width:100%}[hidden]{display:none}</style><header><h1>MatchVerse Admin</h1><input type="search" aria-label="Find a section" placeholder="Find a section"></header><main>'+entries.map(([key,title,group])=>'<article><small>'+group+'</small><h2>'+title+'</h2><a href="admin-redesign/'+key+'-390.png"><img loading="lazy" src="admin-redesign/'+key+'-390.png" alt="'+title+'"></a></article>').join('')+'</main><script>document.querySelector("input").oninput=e=>document.querySelectorAll("article").forEach(a=>a.hidden=!a.textContent.toLowerCase().includes(e.target.value.toLowerCase()))</script>')
}finally{await browser.close();server.close()}
