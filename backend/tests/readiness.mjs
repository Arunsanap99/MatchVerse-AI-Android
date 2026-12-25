import assert from 'node:assert/strict'
import {createApp} from '../src/app.ts'
import {randomUUID} from 'node:crypto'
// Bind a read-only integration test to loopback and use a one-time in-memory test identity.
const token=randomUUID()
const app=createApp({tokenVerifier:async input=>input===token?{id:randomUUID(),role:'admin',email:null,fullName:null}:null})
const server=app.listen(0,'127.0.0.1')
try{
 await new Promise(resolve=>server.once('listening',resolve))
 const get=async path=>{
 const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/admin/'+path,{headers:{authorization:'Bearer '+token}})
 assert.equal(response.status,200,path)
 return response.json()
 }

 const [overview,catalog,mail,control]=await Promise.all(['overview','catalog','email','scans/control'].map(get));
 assert.equal(typeof overview.devices,'number');
 console.log('API overview via ephemeral loopback identity, live database');
 console.log('Devices',overview.devices,'push enabled',overview.pushEnabled,'SMTP',mail.state,mail.reason||'');
 for(const p of overview.ai)console.log(p.name,p.state);
 console.log('Schedule',control.enabled,control.minutes,'minutes');
 for(const item of catalog.items.filter(x=>['linkedin','hiredoor','jsearch'].includes(x.id)))console.log(item.id,item.envConfigured?'credentials present':'credentials absent',item.blocker);
 const auth=await fetch(process.env.SUPABASE_URL+'/auth/v1/authorize?provider=google&redirect_to=matchverse%3A%2F%2Fauth&code_challenge_method=s256&code_challenge='+randomUUID().replaceAll('-','')+randomUUID().slice(0,12),{redirect:'manual'});
 const location=auth.headers.get('location');
 console.log('OAuth initiation',auth.status,!!location&&new URL(location).hostname==='accounts.google.com'?'Google redirect':'No Google redirect');
}finally{server.close()}
