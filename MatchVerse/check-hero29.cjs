const es=require('../admin/node_modules/esbuild'),{chromium}=require('../backend/node_modules/playwright'),fs=require('fs');
(async()=>{const e=require('../backend/node_modules/dotenv').parse(fs.readFileSync('../backend/.env'));const db=require('../backend/node_modules/@supabase/supabase-js').createClient(e.SUPABASE_URL,e.SUPABASE_PUBLISHABLE_KEY);
const {data,error}=await db.from('promotions').select('*').eq('creative','skillverse');if(!data?.length)throw Error(error?.code||'missing');
const js=await es.build({stdin:{contents:"import {createRoot} from 'react-dom/client';import {Hero} from './src/components/mv/Hero';createRoot(document.querySelector('main')).render(<Hero signedIn={false}/>);",loader:'tsx',resolveDir:process.cwd()},resolveExtensions:['.web.tsx','.web.ts','.web.js','.tsx','.ts','.js','.json'],jsx:'automatic',alias:{'@react-native/assets-registry/registry':process.cwd()+'/node_modules/react-native-web/dist/modules/AssetRegistry/index.js','react-native-svg':process.cwd()+'/node_modules/react-native-svg/src/index.ts','react-native':'react-native-web','@':process.cwd()+'/src'},define:{__DEV__:'false','process.env.NODE_ENV':'"production"'},loader:{'.png':'dataurl'},bundle:true,write:false,plugins:[{name:'isolated',setup(b){b.onLoad({filter:/NativeSvgSoundModule.ts$/},()=>({contents:"export default null"}));b.onResolve({filter:/^(expo-router|@\/lib\/supabase|@react-native-async-storage\/async-storage)$/},a=>({path:a.path,namespace:'qa'}));b.onLoad({filter:/.*/,namespace:'qa'},()=>({resolveDir:process.cwd(),contents:"export {useEffect as useFocusEffect} from 'react';export const router={};export default {getItem:async()=>null,setItem:async()=>{}};export function getSupabaseClient(){const q={select:()=>q,contains:()=>q,order:()=>q,limit:()=>({data:window.rows})};return {from:()=>q,rpc:async()=>({})}}" }))}}]});
const browser=await chromium.launch({channel:'msedge'});try{const p=await browser.newPage();p.on('pageerror',e=>console.log(e.message.slice(0,90)));let css='body{background:#f8fafc;margin:18px}';for(let file of fs.readdirSync('assets/fonts').filter(f=>f.endsWith('.ttf')))css+='@font-face{font-family:MV'+file.match(/\d+/)[0]+';src:url(data:font/ttf;base64,'+fs.readFileSync('assets/fonts/'+file).toString('base64')+')}';await p.setContent('<style>'+css+'</style><main></main>');await p.evaluate(data=>window.rows=data,data);await p.setViewportSize({width:360,height:250});await p.addScriptTag({content:js.outputFiles[0].text});p.setDefaultTimeout(7000);
const dots=p.getByLabel(/^Slide \d+$/);await p.getByLabel('Slide 8',{exact:true}).waitFor();
if(await dots.count()!==8||await p.getByText('SkillVerse AI',{exact:true}).count()!==2)throw Error('campaign ratio');
const active=async n=>{const btn=p.getByLabel('Slide '+n,{exact:true});await btn.click();await p.waitForTimeout(620)};
await p.waitForTimeout(2350);
if((await p.getByText('See where you fit',{exact:true}).boundingBox()).x>360)throw Error('auto');
await p.getByLabel('Pause slides').click();console.log('PASS 6 MatchVerse + 2 SkillVerse, autoplay and pause');
for(const w of [320,360,412]){
 await p.setViewportSize({width:w,height:235});await p.waitForTimeout(260);
 for(const i of [1,2,3,4,5,6,7,8]){await active(i);
 const label=['Find your next role','See where you fit','Your career starts','Practice with purpose','Start your career','Work from anywhere','Practice coding','Track your progress'][i-1];
 const box=await p.getByText(label,{exact:false}).first().boundingBox();
 if(!box||box.x<0||box.x+box.width>w)throw Error('layout '+w+' '+i+' '+JSON.stringify(box));
 if(i===3||i===7){const art=await p.locator('svg[viewBox="0 0 120 120"]').nth(i===3?0:1).boundingBox();if(!art||art.x<0||art.x+art.width>w)throw Error('art')}
 if(w===360||i===3||i===7)await p.screenshot({path:'../artifacts/hero29-'+w+'-'+i+'.png'});
 }
 console.log('PASS 8 slides at '+w);
}
await p.getByLabel('Play slides').click();await p.waitForTimeout(3050);
if((await p.getByText('Find your next role',{exact:true}).first().boundingBox()).x<0)throw Error('loop');
console.log('PASS wrap');
await p.evaluate(()=>{window.rows=[];document.body.innerHTML='<main></main>'});await p.addScriptTag({content:js.outputFiles[0].text});await p.waitForTimeout(600);
if(await p.getByText('SkillVerse AI',{exact:true}).count()||await dots.count()!==6)throw Error('disabled');
console.log('PASS disabled campaign leaves 6 MatchVerse slides');
}finally{await browser.close()}})().catch(e=>{console.log(e.message.slice(0,240));process.exitCode=1}).finally(()=>process.exit(process.exitCode||0))