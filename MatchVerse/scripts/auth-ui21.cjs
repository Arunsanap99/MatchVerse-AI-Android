const fs=require('fs');fs.mkdirSync('../artifacts/ui21',{recursive:true});const es=require('../../admin/node_modules/esbuild'), {chromium}=require('../../backend/node_modules/playwright'),path=require('path')
const routes=['auth','forgot-password']
const entry="import React from 'react';import {createRoot} from 'react-dom/client';"+routes.map((r,i)=>"import S"+i+" from './src/app/"+r+"';").join('')+"const views=["+routes.map((r,i)=>'S'+i).join(',')+"];let root=createRoot(document.getElementById('app'));window.render=i=>root.render(React.createElement(views[i],{key:i}));"
;(async()=>{
const j={data:[]};let b=await es.build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},write:false,bundle:true,platform:'browser',alias:{'react-native':'react-native-web','@':path.resolve('src')},define:{global:'globalThis',__DEV__:'false','process.env.NODE_ENV':'"production"'},loader:{'.png':'dataurl'},resolveExtensions:['.web.js','.web.tsx','.tsx','.ts','.js'],logLevel:'silent',plugins:[{name:'test-boundaries',setup(api){
api.onResolve({filter:/^(expo-web-browser|expo-router|react-native-safe-area-context|react-native-svg|@\/providers\/AuthProvider|@\/lib\/.*)$/},a=>a.path==="@/lib/authMessages"?{path:path.resolve("src/lib/authMessages.ts")}:a.path==="@/lib/oauthReturn"?{path:path.resolve("src/lib/oauthReturn.ts")}:({path:a.path,namespace:'test'}))
api.onLoad({filter:/.*/,namespace:'test'},a=>({resolveDir:process.cwd(),loader:'js',contents:a.path==='react-native-svg'?"export default 'svg';"+'Path Rect Circle G Line Polygon Polyline Ellipse Defs LinearGradient RadialGradient Stop ClipPath Text Svg Use Mask TSpan TextPath Symbol Image Pattern ForeignObject'.split(' ').map(x=>"export const "+x+"='"+x[0].toLowerCase()+x.slice(1)+"';").join(''):a.path==='react-native-safe-area-context'?"export {View as SafeAreaView} from 'react-native-web';export const useSafeAreaInsets=()=>({bottom:0,top:0,left:0,right:0})":a.path==='expo-web-browser'?"export const maybeCompleteAuthSession=()=>{},openAuthSessionAsync=async()=>({type:'cancel'})":a.path==='expo-router'?"export const usePathname=()=>window.pdf===2?'/home':'',router={replace(){},push(){}},useLocalSearchParams=()=>({}),useFocusEffect=()=>{}":a.path==='@/lib/jobsData'?"export const fetchCompanies=async()=>[],fetchPublishedJobs=async()=>({items:"+JSON.stringify(j.data)+",total:6}),formatRelativeDate=()=>'',fetchPublishedJobById=async()=>null":a.path==='@/lib/supabase'?"export const getSupabaseClient=()=>({auth:{resend:async()=>({error:null})}})":a.path.includes('AuthProvider')?"export const useAuth=()=>({loading:false,isConfigured:true,signIn:async()=>({needsEmailConfirmation:true,error:'Verify your email'}),sendPasswordReset:async()=>({error:null})})":"module.exports=new Proxy({},{get:(a,k)=>k==='__esModule'?true:k==='apiClient'?{}:()=>Promise.resolve(k==='fetchPublishedJobs'?{items:[],total:0}:[])})"}))
}}]})
const browser=await chromium.launch({headless:true,chromiumSandbox:true})
try{const p=await browser.newPage({viewport:{width:390,height:844}});p.on('pageerror',err=>console.log('render error',err.message.slice(0,100)));await p.setContent('<style>body{margin:0}#app{display:flex;flex-direction:column;height:100vh}</style><div id="app"></div>');const css=fs.readdirSync('assets/fonts').filter(x=>x.endsWith('.ttf')).map(x=>'@font-face{font-family:MV'+x.match(/\d{3}/)[0]+';src:url(data:font/ttf;base64,'+fs.readFileSync('assets/fonts/'+x).toString('base64')+')}').join('')
await p.addStyleTag({content:css});await p.evaluate(()=>Promise.all([400,500,600,700].map(w=>document.fonts.load('14px MV'+w))));await p.addScriptTag({content:b.outputFiles[0].text});p.setDefaultTimeout(5000);
const assert=require('node:assert/strict');
await p.evaluate(()=>window.render(0));
await p.locator('input').first().fill('qa@example.invalid');
await p.locator('input').nth(1).fill('fixture');
await p.getByText('Sign In',{exact:true}).last().click();
await p.getByText('Resend verification email',{exact:true}).click();
await p.getByText(/Resend in /).waitFor();
await p.getByLabel('Signup verification code').fill('012345');
await p.screenshot({path:'../artifacts/ui21/verify.png'});
await p.evaluate(()=>{const t=Date.now();Date.now=()=>t+602000});
await p.getByText(/Code expired/).waitFor();
console.log('PASS verification, resend countdown and expiry UI fixture');
await p.evaluate(()=>window.render(1));
await p.getByPlaceholder('you@example.com').fill('qa@example.invalid');
await p.getByText('Send Reset Code',{exact:true}).click();
await p.getByLabel('Code digit 1').fill('012345');
await p.waitForTimeout(250);
assert.equal(await p.getByLabel('Code digit 6').inputValue(),'5');
await p.screenshot({path:'../artifacts/ui21/recovery.png'});
console.log('PASS recovery code paste across six digits');
}finally{await browser.close()}
})().catch(e=>{console.log(e.message.slice(0,1500));process.exitCode=1})