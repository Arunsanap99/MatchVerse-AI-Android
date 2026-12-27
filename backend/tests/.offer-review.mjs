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
 await page.goto('https://admin.test/');
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await wait('Job scanning');await wait('Active sources');
 if(process.argv.includes('--scan')){
   await page.waitForFunction(()=>document.body.innerText.includes('completed'));
   await snap('admin49-home');
   await label('Terminal').click();await label('Refresh live scraping').waitFor();
   await page.waitForTimeout(1700);await snap('admin-section-live');
   await label('Go back').click();await wait('Job scanning');
   simulated={phase:'running',completed:1,total:2,current_source:'lever',failed:['ashby'],enabled:false};
   await label('Refresh scan status').click();
   await wait('Failed: ashby');await page.getByText(/Scanning lever/).first().waitFor();
   await label('View failed sources').click();
   await wait('Job sources');
   if(await page.evaluate(()=>window.initialFilter)!=='failed')throw Error('Failed source shortcut');
   await page.getByText(/^\d+ sources?$/).first().waitFor();
   console.log('Simulated independent failure and running source labels, failed list navigation passed');
 }else if(process.argv.includes('--reports')){
   await page.evaluate(()=>window.go('/admin/reports'));
   await wait('Share CSV');await snap('admin-section-reports');
   for(const days of ['1','30','90']){
     await click(days+'d');
     await wait('Last '+days+(days==='1'?' day':' days'));
     await wait('Share CSV');
   }
 }else if(flow){
   const candidate=await browser.newPage({viewport:{width:390,height:844}});
   candidate.setDefaultTimeout(8000);
   await candidate.route('**/*',r=>{
     const u=new URL(r.request().url());
     if(u.origin!=='https://admin.test')return r.abort();
     if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<div id="root"></div>'});
     if(u.pathname!=='/api/v1/candidate/configuration')return r.abort();
     const effective=versions.filter(v=>v.state!=='draft');
     const items=effective.filter((v,i)=>effective.findIndex(x=>x.key===v.key)===i&&v.state==='published'&&['public','test'].includes(v.audience)).map(v=>({...v,preview:v.audience!=='public'}));
     return r.fulfill({json:{items,revision:versions.length,now:new Date().toISOString(),next:null,testCheckout:false}});
   });
   await candidate.goto('https://admin.test/?candidate');
   await candidate.addScriptTag({content:bundle.outputFiles[0].text});
   await candidate.getByText('Free',{exact:true}).first().waitFor();
   const signal=()=>candidate.evaluate(n=>window.handlers.mv_config_signal({new:{revision:n}}),versions.length);
   const submit=async()=>{await wait('Confirm');await click('Confirm');await wait('Action Completed');await click('OK')};
   for(const [section,kind] of [['subscriptions','plan'],['promotions','offer']]){
     await page.evaluate(s=>window.go('/admin/'+s),section);
     await click('Draft '+kind);
     await label('identifier').fill('qa-'+kind);
     const name='Local QA '+kind;
     await label('name').fill(name);
     await label('description').fill('Local component check');
     await click('Review');await submit();
     await signal();await candidate.waitForTimeout(250);
     const card=candidate.getByText(name,{exact:true});
     if(await card.count())throw Error('Draft visible');
     await click('Publish to everyone');await submit();await signal();
     await card.waitFor();
     if(kind==='offer'&&versions[0].payload.placement!=='home')throw Error('Wrong placement');
     await wait('Pause');
     await click('Pause');await submit();await signal();
     await card.waitFor({state:'detached'});
     await click('Resume');await submit();await signal();await card.waitFor();
     await wait('Pause');
     await click('Pause');await submit();await signal();await card.waitFor({state:'detached'});
     console.log('Isolated draft, publish, pause and resume passed:',kind);
   }
   const eligibleCoupon={key:'coupon:welcome25',version:1,payload:{name:'Welcome discount',plan:'free',discount:'percent',value:25,minimum:50000,eligibility:'first'},state:'published',audience:'test'};
   const linkedOffer={key:'offer:welcome',version:1,payload:{name:'Welcome offer',placement:'home',coupon:'welcome25',plan:'free',description:'Save on your first eligible purchase.'},state:'published',audience:'test'};
   for(const font of ['400','600','700']){
     const file=(await import('node:fs')).readdirSync(resolve(root,'assets/fonts')).find(name=>name.includes(font)&&name.endsWith('.ttf'));
     if(file)await candidate.addStyleTag({content:'@font-face{font-family:MV'+font+';src:url(data:font/ttf;base64,'+readFileSync(resolve(root,'assets/fonts',file)).toString('base64')+');}'});
   }
   versions.unshift(eligibleCoupon,linkedOffer);await signal();
   await candidate.getByText('WELCOME25',{exact:true}).last().waitFor();await candidate.getByText('25% off').last().waitFor();
   await candidate.getByText('First purchase only').last().waitFor();await candidate.getByText('Minimum spend INR 500.00').last().waitFor();
   for(const width of [320,390]){await candidate.setViewportSize({width,height:844});await candidate.getByText('Welcome offer',{exact:true}).locator('..').screenshot({path:resolve(output,'offer-coupon-'+width+'.png')});if(await candidate.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('Coupon overflow')}
   versions.unshift({...eligibleCoupon,version:2,payload:{...eligibleCoupon.payload,discount:'fixed',value:12550}});await signal();await candidate.getByText('INR 125.50 off').last().waitFor();console.log('Fixed discount update passed');
   versions.unshift({...eligibleCoupon,state:'paused',version:2});await signal();await candidate.getByText('Welcome offer').waitFor({state:'detached'});console.log('Eligible discount, minimum, first purchase and linked coupon pause passed');
   await candidate.close();
 }else{
 await snap('admin49-home');await label('Recruitment').click();await wait('Job sources');await label('Recruitment').click();await click('More statistics');await click('Hide details');
 simulated={phase:'queued',completed:0,total:1,failed:[],stop_requested:false};
 await label('Refresh scan status').click();await wait('QUEUED');
 if(!await label('Scan Now').isDisabled())throw Error('Queued scan permits duplicate start');
 simulated=null;await label('Refresh scan status').click();
 console.log('simulated queued scan blocks duplicate start');
 await label('Terminal').click();await page.getByText(/^(Scan All Enabled|Emergency Stop)$/).first().waitFor();await snap('admin49-live');
 await page.setViewportSize({width:320,height:850});await snap('admin49-live-320');
 await page.setViewportSize({width:390,height:844});
 await label('Minimize terminal').click();await click('Show live terminal');
 await label('Pause auto-scroll').click();await label('Resume auto-scroll').click();
 for(const level of ['ERROR','WARN','INFO','ALL'])await click(level);
 await label('Open full-screen terminal').click();
 await page.getByText(/Live Scraping Terminal/).first().waitFor();
 await page.getByLabel('Minimize terminal',{exact:true}).last().click();
 await label('Clear terminal display').click();
 if(await txt('Emergency Stop').isVisible()){await click('Emergency Stop');await wait('Retry (1)');await page.waitForTimeout(900);await click('Retry (1)');await wait('Scan All Enabled');await page.waitForTimeout(900)}
 await click('Scan All Enabled');await wait('Emergency Stop');await page.waitForTimeout(800);await click('Emergency Stop');await wait('Retry (1)');await page.waitForTimeout(800);await click('Retry (1)');await wait('Scan All Enabled');
 await page.waitForTimeout(800);await click('Verify Links');await wait('Action Accepted');await click('OK');
 simulated=null;await label('Refresh live scraping').click();
 await label('Go back').click();await wait('Job scanning');
 for(const [name,destination] of [['Sources','Job sources'],['Schedule','Automation']]){await label(name).click();await wait(destination);await label('Go back').click();await wait('Job scanning')}
 for(const [name,destination] of [['Published jobs','Jobs'],['Users','Users'],['Active sources','Job sources'],['Companies','Companies & content']]){
 await page.locator('[aria-label^="'+name+' "]').first().click();await wait(destination);
 if(name==='Published jobs'){
   await wait('Official posting');
   if(await page.evaluate(()=>window.initialFilter)!=='published')throw Error('Missing published filter');
 }
 if(name==='Active sources'){
   await wait(registry.filter(s=>s.enabled).length+' sources');
   if(await page.evaluate(()=>window.initialFilter)!=='enabled')throw Error('Missing enabled filter');
 }
 await label('Go back').click();await wait('Job scanning');}
 const search=page.getByPlaceholder('Search admin sections...');
 await search.fill('schedule');await label('Automation').waitFor();await search.fill('zzzz');await wait('No matching admin tools.');await label('Clear search').click();
 await search.fill('job sources');await label('Job sources').click();
 await page.waitForFunction(()=>/\b\d+ sources?\b/.test(document.body.innerText));if(!registry.length||registry.length!==catalog.length)throw Error('Catalog mismatch');const count=v=>v+' source'+(v===1?'':'s');
 const available=registry.filter(r=>catalog.find(x=>x.id===r.id)?.available && r.enabled);
 await click('Operational');await wait(count(catalog.filter(r=>r.classification==='operational').length));
 await click('Ready');await wait(count(available.length));
 await click('Scan interval');await wait('Review');await click('Review');await wait('Confirm');await click('Cancel');await click('Cancel');
 await click('Disabled');await wait(count(registry.filter(r=>!r.enabled).length));
 await click('Blocked');await wait(count(catalog.filter(r=>!r.available).length));await click('All');await wait(count(registry.length));
 await page.getByPlaceholder('Search job sources...').fill('linkedin');await wait('1 source');
 await label('Go back').click();await wait('Job scanning');
 console.log('Navigation, filters, source search and terminal passed');
 const sections=await page.evaluate(()=>window.sections);
 const from=process.argv.find(x=>x.startsWith('--from='))?.slice(7);
 if(from&&!sections.some(([key])=>key===from))throw Error('Unknown section');
 for(const [k,title,,group] of sections.slice(from?sections.findIndex(([key])=>key===from):0)){
  if(!await label(title).isVisible())await label(group).click();
  await label(title).click();await wait(title);
  await page.waitForFunction(()=>document.body.innerText.includes('No matching records.')||document.body.innerText.trim().split('\n').length>2);
  await page.waitForTimeout(2300);
  if(k==='overview'){
    await page.setViewportSize({width:320,height:850});await snap('admin-clean-overview-320');
    await page.setViewportSize({width:390,height:844});
  }
  if(k==='reports')await wait('Share CSV');
  if(k==='subscriptions')await wait('Current plan');
  if(k==='promotions')await wait('Home offers');
  if(k==='settings')await wait('App maintenance');
  if(k==='users')await wait('Complimentary access');
  if(k==='jobs'){await wait('Official posting');const range=page.getByLabel('Job visibility',{exact:true}).first();await range.scrollIntoViewIfNeeded();const card=range.locator('..');await card.getByText('hidden',{exact:true}).click();await card.getByText('Review: Hide').waitFor();await page.screenshot({path:resolve(output,'job-moderation-mobile.png')});await card.getByText('Review: Hide').click();await click('Cancel');console.log('Job visibility preview and cancel passed')}
  if(k==='sources')await wait(count(registry.length));
  await page.getByRole('progressbar').first().waitFor({state:'hidden',timeout:6000}).catch(()=>{});
  if(k!=='live')await page.getByText(/^Updated /).first().waitFor();
  await snap('admin-section-'+k);
  if(k==='overview'){
    await label('Open Registered users').click();await wait('Users');await wait('Complimentary access');
    await page.evaluate(()=>window.go('/admin/overview'));await wait('Registered users');
  }
  if(k==='roles'){
    const q=page.getByPlaceholder('Search roles & permissions...');
    await q.fill('support');await wait('support manager');await label('Clear search').click();
  }
  if(k==='security'){
    await wait('Verified Admin API');await label('Refresh section').click();await wait('Your access');
  }
  if(k==='audit'){
    await click('Failed');await page.waitForTimeout(250);
    if(await page.getByText(/^Success \d+/).count())throw Error('Audit filter');
    if(await label('Event details').isVisible())await label('Event details').click();
    await click('Success');await click('All');
  }
  if(k==='payments'){
    await click('Open payment sandbox');await wait('Sandbox unavailable. Check access and retry.');
    await label('Retry sandbox').click();await wait('Sandbox unavailable. Check access and retry.');
    if(sandboxCalls!==4)throw Error('Expected two read pairs only');
    await click('Close sandbox');console.log('Simulated denied sandbox and retry passed');
  }
  if(k==='settings'){
    await label('Configure AI job matching').click();await click('Review');await wait('Confirm');await click('Cancel');await click('Cancel');
  }
  if(k==='settings'){
    const before=configReads;
    await page.evaluate(()=>{window.handlers.mv_config_signal();window.handlers.mv_config_signal()});
    await page.waitForTimeout(1250);
    if(configReads!==before+1)throw Error('Expected one configuration refresh for two signals');
    console.log('simulated configuration refresh coalesced');
  }
  if(await txt('More actions').isVisible()){await click('More actions');await wait('Less');}
  if(k==='jobs'){
    await click('Details');await wait('OK');await page.getByText(/Pay: /).first().waitFor();await snap('admin-job-detail');await click('OK');
    await click('New draft');await wait('Review');await click('Cancel');
    const listed=page.waitForResponse(r=>r.url().includes('&pay=listed'));
    await click('Pay listed');const payRows=(await (await listed).json()).items;
    if(!Array.isArray(payRows))throw Error('Salary filter request failed');
    if(payRows.some(row=>!row.salary_text))throw Error('Missing advertised pay');
    if(payRows.length){await wait(payRows[0].salary_text);await snap('admin-clean-pay')}
    console.log('Real salary rows on first page',payRows.length);
    await click('All');
    await page.getByPlaceholder('Search jobs by title or company...').fill('engineer');await click('Find');await wait('Official posting');
    await click('Published');await wait('Official posting');
  }
  if(k==='sources'){await wait(count(registry.length));await click('Failed');await page.getByText(/^\d+ sources?$/).first().waitFor();await click('All');await wait(count(registry.length))}
  if(k==='users'){await page.getByPlaceholder('Search users by name or email...').fill('no-results-test');await click('Find');await wait('No matching records.');await label('Clear search').click()}
  if(k==='reports'){for(const days of ['1','30','90','7']){await click(days+'d');await wait('Last '+days+(days==='1'?' day':' days'));await wait('Share CSV')}}
  const checkConfirm=async name=>{
    await wait('Confirm');
    if(!process.argv.includes('--controls')){await click('Cancel');return false}
    if(name==='Edit company')await snap('admin-confirm');
    const before=writes.length;
    await click('Confirm');await wait(name==='Verify SMTP'?'SMTP Status':'Action Completed');await click('OK');
    if(writes.length!==before+1)throw Error('Unexpected dispatch: '+name);
    await page.waitForTimeout(900);
    return true;
  };
  const review=async name=>{await click(name);await wait('Review');
    if(name==='New coupon'){await label('code').fill('LOCALQA');await label('discount_percent').fill('10')}
    if(name.startsWith('Draft ')&&process.argv.includes('--controls')){
      await label('identifier').fill('qa-'+k);
      await label('name').fill('Local QA '+k);
      if(k==='coupons')await label('plan').fill('free');
      else await label('description').fill('Isolated control check');
    }
    await click('Review');if(!await checkConfirm(name))await click('Cancel');console.log('reviewed',name)};
  const cancel=async name=>{await click(name);await checkConfirm(name);console.log('checked',name)};
  if(k==='users'){
    await review('Complimentary access');await cancel('Suspend 30 days');await cancel('Restore');
    await click('Show demo accounts');await click('Hide demo accounts');
  }
  if(k==='automation'){await review('Edit Time (IST)');await review('Edit Interval')}
  if(k==='ai'){await review('Edit threshold');await review('New article');await cancel('Toggle semantic tie-break')}
  if(k==='content')await review('Edit company');
  if(k==='notifications')await review('New announcement');
  if(k==='subscriptions')await review('Draft plan');
  if(k==='coupons')await review('Draft coupon');
  if(k==='promotions')await review('Draft offer');
  if(k==='promotions')await review('New banner');
  if(k==='coupons'&&await txt('New coupon').isVisible())await review('New coupon');
  if(k==='subscriptions'&&await txt('New plan').isVisible())await review('New plan');
  if(k==='tickets'&&await txt('Reply').isVisible())await review('Reply');
  if(k==='health'&&await txt('Verify SMTP').isVisible())await cancel('Verify SMTP');
  if(k==='automation'&&await txt('Expiry Sweep').isVisible())await cancel('Expiry Sweep');
  if(k==='updates'){await click('Save APK draft');await wait('Review');await click('Review');await wait('Confirm');await click('Cancel');await click('Cancel')}
  if(k==='automation'){await click('Set Frequency');await wait('Review');await click('Review');await wait('Confirm');await click('Cancel');await click('Cancel');await click('Set Frequency');await click('Review');await click('Confirm');await wait('Action Completed');await click('OK')}
  await label('Go back').click();await wait('Job scanning');console.log('opened',k);
 }
 for(const width of [320,430]){await page.setViewportSize({width,height:850});await snap('admin49-home-'+width);if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('Overflow')}
 }
 console.log('GET endpoints',seen.size,'errors',bad,errors,'simulations',writes);
 if(errors.length||bad.length)process.exitCode=1;
}catch(e){console.log('Failed on',await page.evaluate(()=>window.section),bad,writes);throw e}finally{await browser.close();server.close()}
