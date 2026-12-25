import '../src/config/env.ts';
import {createApp} from '../src/app.ts';
import {getSupabaseAdminClient} from '../src/lib/supabase.ts';
import {createClient} from '@supabase/supabase-js';
import {randomUUID} from 'node:crypto';


import assert from 'node:assert/strict';
if(process.env.APPROVED_TEMPORARY_USERS!=='yes')throw Error('Requires temporary account approval');
const admin=getSupabaseAdminClient();
const db=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const ok=r=>{if(r.error)throw Error('Database '+r.error.code);return r.data};
const email='mv-'+randomUUID()+'@example.com',password=randomUUID()+'Aa1!';
const server=createApp().listen(0,'127.0.0.1');
let uid;
try{
 const {user}=ok(await admin.auth.admin.createUser({email,password,email_confirm:true}));
 uid=user.id;
 const {session}=ok(await db.auth.signInWithPassword({email,password}));
 const job=ok(await db.from('jobs').select('id').eq('status','published').limit(1).single());

 const send=(path,method,payload)=>fetch('http://127.0.0.1:'+server.address().port+'/api/v1/'+path,{method,headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
 const update=(status,values={})=>send('candidate/applications','PUT',{jobId:job.id,status,...values});
 const first=await update('applied',{notes:'Temporary integration check'});
 assert.equal(first.status,200);
 const original=(await first.json()).item;
 const next=await update('screening');
 assert.equal(next.status,200);
 const item=(await next.json()).item;
 assert.equal(item.notes,original.notes);
 assert.ok(original.applied_at&&original.applied_at===item.applied_at);
 assert.equal((await update('applied')).status,409);
 console.log('PASS private tracker preserves notes and date, rejects duplicate application regression');
 const support={category:'support',subject:'Internal integration check',body:'Temporary isolated record',user_id:uid,request_key:randomUUID()};
 const ticket=ok(await db.from('support_tickets').insert(support).select('id').single());
 assert.equal((await db.from('support_tickets').insert(support)).error?.code,'23505');
 const confirm=ok(await db.from('support_tickets').select('id').eq('user_id',uid).eq('request_key',support.request_key).single());
 assert.equal(confirm.id,ticket.id);
 assert.equal((await send('admin/support/'+ticket.id+'/reply','POST',{id:randomUUID(),body:'Unauthorized test'})).status,403);
 console.log('PASS ticket retry lookup, duplicate rejection and candidate cannot issue admin replies');
} catch(e){console.log('FAIL',e.name,e.code||'',String(e.message).slice(0,130));process.exitCode=1}
finally{server.close();if(uid){ok(await admin.auth.admin.deleteUser(uid));const remaining=ok(await admin.from('support_tickets').select('id').eq('user_id',uid));assert.equal(remaining.length,0);console.log('Temporary account removed')}}
