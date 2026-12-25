import '../src/config/env.ts';
import {getSupabaseAdminClient} from '../src/lib/supabase.ts';
import {createClient} from '@supabase/supabase-js';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/app.ts';
import {once} from 'node:events';
import assert from 'node:assert/strict';
if(process.env.APPROVED_TEMPORARY_USERS!=='yes')throw Error('Approval required');
const db=getSupabaseAdminClient(),users=[];
process.env.AI_PROVIDER_ORDER='gemini';
const server=createApp().listen(0,'127.0.0.1');await once(server,'listening');
function ok(r){if(r.error)throw Error('Database '+r.error.code);return r.data}
try{
for(let i=0;i<2;i++){
 const c=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const email='mv-'+randomUUID()+'@example.com',password=randomUUID()+'Qa8!';
 const id=ok(await db.auth.admin.createUser({email,password,email_confirm:true})).user.id;
 const entry={c,id};users.push(entry);entry.token=ok(await c.auth.signInWithPassword({email,password})).session.access_token
}
const [a,b]=users;
const api=(route,body)=>fetch('http://127.0.0.1:'+server.address().port+'/api/v1/'+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+a.token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
ok(await a.c.from('learning_steps').insert({step:'javascript:0'}));
assert.equal(ok(await a.c.from('learning_steps').select('*')).length,1);
assert.equal(ok(await b.c.from('learning_steps').select('*')).length,0);
assert((await b.c.from('learning_steps').insert({user_id:a.id,step:'x'})).error);
ok(await b.c.from('learning_steps').delete().eq('user_id',a.id));
assert.equal(ok(await a.c.from('learning_steps').select('*')).length,1);
ok(await a.c.from('learning_steps').delete().eq('step','javascript:0'));
ok(await a.c.from('matchy_feedback').insert({topic:'resume',helpful:true}));
assert((await b.c.from('matchy_feedback').select('*')).error);
assert(ok(await a.c.from('matchy_knowledge').select('*')).length>=6);
assert((await a.c.from('matchy_knowledge').insert({topic:'QA',answer:'Private test'})).error);
assert((await a.c.from('match_preferences').update({gap_threshold:55}).eq('id',true)).error);
assert.equal((await api('admin/intelligence')).status,403);
assert.equal((await api('candidate/matches')).status,200);
assert((await (await api('candidate/matches')).json()).needsResume);
console.log('PASS live candidate sign-in, cross-account progress isolation, knowledge & settings write denial, feedback privacy, admin 403, no resume guard');
assert.equal((await api('candidate/matchy',{text:'OTP: 123456',language:'English'})).status,400);
const ai=await api('candidate/matchy',{text:'Where can I upload a resume?',language:'English'});
console.log('Matchy HTTP',ai.status);
if(ai.ok){const result=await ai.json();assert.equal(result.provider,'gemini');assert.equal(result.topic,'resume');assert(/resume/i.test(result.reply));console.log('PASS Gemini intent and guidance')}else process.exitCode=2;
}finally{server.close();for(const u of users)ok(await db.auth.admin.deleteUser(u.id));console.log('Temporary users removed',users.length)}
