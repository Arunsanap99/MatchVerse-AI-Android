import {it} from 'node:test';
import assert from 'node:assert/strict';
import {resolveRuntime} from '../src/config/runtime.js';
it('uses the project Gemini setting locally and respects production injection',()=>{
 const source={NODE_ENV:'development',GEMINI_API_KEY:'local'};
 const host={GEMINI_API_KEY:'host'};
 assert.equal(resolveRuntime(source,host).GEMINI_API_KEY,'local');
 assert.equal(resolveRuntime(source,{...host,NODE_ENV:'production'}).GEMINI_API_KEY,'host');
 assert.equal(host.GEMINI_API_KEY,'host');
});
it('resolves nonempty aliases without enabling delivery or copying a generic password',()=>{
 const config=resolveRuntime({SMTP_PASS:'',GMAIL_APP_PASSWORD:'example',GROQ_KEY:'example',HIREDOOR_PASS:'example',PASSWORD:'other'},{});
 assert.equal(config.SMTP_PASS,'example');
 assert.equal(config.GROQ_API_KEY,'example');
 assert.equal(config.HIREDOOR_PASSWORD,'example');
 assert.equal(config.LINKEDIN_PASSWORD,undefined);
 assert.equal(config.SMTP_ENABLED,undefined);
});

import {runAlertStages} from '../src/services/notifications/pushSender.js';
it('isolates a failed delivery stage from other reminders and alerts',async()=>{
 const events:string[]=[];
 const failed=await runAlertStages({receipts:async()=>{throw Error('Offline')},deadlines:async()=>events.push('deadlines'),matches:async()=>events.push('matches')});
 assert.deepEqual(failed,['receipts']);assert.deepEqual(events,['deadlines','matches']);
});
