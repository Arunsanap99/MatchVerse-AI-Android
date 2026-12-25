import assert from 'node:assert/strict';
import { it } from 'node:test';
import { z } from 'zod';
import nodemailer from 'nodemailer';
import { structured } from '../src/services/matching/providers.js';
import { mailStatus, verifyMail } from '../src/services/notifications/mail.js';
it('stops retry storms when both inference providers are offline', async (t) => {
  Object.assign(process.env, { ENABLE_GEMINI:'true', ENABLE_GROQ:'true', GEMINI_API_KEY:'test', GROQ_API_KEY:'test', AI_PROVIDER_ORDER:'gemini,groq', AI_REQUESTS_PER_MINUTE:'10' });
  const stub=t.mock.method(globalThis,'fetch',async () => { throw new TypeError('offline'); });
  for (const q of ['first','second']) assert.equal(await structured('offline',q,z.object({})),null);
  assert.equal(stub.mock.callCount(),2);
});
it('invalidates SMTP verification on credential change and fails closed offline',async(t)=>{
  Object.assign(process.env,{SMTP_USER:'test@example.invalid',SMTP_PASS:'first',SMTP_HOST:'smtp.gmail.com',SMTP_PORT:'465',SMTP_SECURE:'true',SMTP_ENABLED:'false'});
  assert.equal(mailStatus().verified,false);
  let online=true;
  t.mock.method(nodemailer,'createTransport',()=>({verify:async()=>{if(!online)throw Error('offline');return true;}, close(){} }));
  assert.equal((await verifyMail()).state,'verified, delivery off');
  process.env.SMTP_PORT='587';
  assert.equal((await verifyMail()).state,'unconfigured');
  process.env.SMTP_SECURE='false';
  assert.equal((await verifyMail()).state,'verified, delivery off');
  process.env.SMTP_PASS='replacement';
  assert.equal(mailStatus().verified,false);
  online=false;
  assert.equal((await verifyMail()).verified,false);
});
