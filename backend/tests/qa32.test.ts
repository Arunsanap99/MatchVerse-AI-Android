import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {createApp} from '../src/app.js';
import {validSignature,testOnly,razorpayTestMode,razorpayLiveMode,isReviewerAccount,webhookEnabled} from '../src/routes/razorpay.js';
import {localInterviewDate} from '../../MatchVerse/src/lib/interviewTime.ts';
import {availableRelease} from '../../MatchVerse/src/lib/releases.ts';
test('local calendar rejects normalized invalid dates',()=>{
 for(const t of ['2027-02-29 12:00','2028-04-31 12:00','2028-02-29 24:00'])assert.ok(isNaN(localInterviewDate(t).getTime()));
 assert.equal(localInterviewDate('2028-02-29 09:30').getHours(),9)
});
test('release eligibility',()=>{
 const r={code:3,minimum:2,sha256:'a'.repeat(64),version:'1',notes:'notes',url:'https://example.org/a.apk'};
 assert.ok(availableRelease(r,2));assert.ok(!availableRelease(r,3));
 for(const bad of [{minimum:4},{url:'http://example.org'},{sha256:'abc'}])assert.ok(!availableRelease({...r,...bad},2))
});
test('payment and webhook signatures, live disabled',async()=>{
 const secret=randomUUID();
 process.env.RAZORPAY_WEBHOOK_SECRET=secret;process.env.PAYMENT_MODE='live';assert.ok(!testOnly());process.env.PAYMENT_MODE='test';process.env.MONETIZATION_ENABLED='false';
 const sign=(s:string)=>createHmac('sha256',secret).update(s).digest('hex');
 assert.ok(validSignature('order_1|pay_2',sign('order_1|pay_2'),secret));
 assert.ok(!validSignature('order_2|pay_2',sign('order_1|pay_2'),secret));
 const server=createApp().listen(0,'127.0.0.1');
 try{
 await new Promise<void>(resolve=>server.once('listening',resolve));
 const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/v1/razorpay/';
 for(const [body,status] of [['{ }',400],['{}',401]] as const){
 const response=await fetch(url+'webhook',{method:'POST',body,headers:{'content-type':'application/json','x-razorpay-signature':sign('{ }')}});
 assert.equal(response.status,status)}
 assert.equal((await fetch(url+'orders',{method:'POST'})).status,401)
 assert.equal((await fetch(url+'qr',{method:'POST'})).status,401)
 assert.equal((await fetch(url+'qr/'+randomUUID())).status,401)
 assert.equal((await fetch(url+'qr/'+randomUUID()+'/regenerate',{method:'POST'})).status,401)
 assert.equal((await fetch(url+'plans')).status,401)
 assert.equal((await fetch(url+'history')).status,401)
 const qrClosed=JSON.stringify({event:'qr_code.closed',payload:{qr_code:{entity:{id:'qr_Test1234',status:'closed',close_by:1700000000}}}});
 assert.equal((await fetch(url+'webhook',{method:'POST',body:qrClosed,headers:{'content-type':'application/json','x-razorpay-signature':'0'.repeat(64)}})).status,401);
 process.env.RAZORPAY_REVIEWER_EMAIL='reviewer@example.com';
 assert.ok(isReviewerAccount({id:'u-rev',email:'reviewer@example.com'}));
 assert.ok(!isReviewerAccount({id:'u-other',email:'other@example.com'}));
 process.env.RAZORPAY_LIVE_APPROVED='false';
 assert.ok(!razorpayLiveMode());
 process.env.NODE_ENV='production';
 process.env.PAYMENT_MODE='test';
 process.env.MONETIZATION_ENABLED='false';
 process.env.RAZORPAY_KEY_ID='rzp_live_12345';
 process.env.RAZORPAY_KEY_SECRET='test_secret';
 assert.ok(!razorpayTestMode());
 assert.ok(webhookEnabled());
 process.env.RAZORPAY_KEY_ID='rzp_test_12345';
 assert.ok(razorpayTestMode());
 process.env.MONETIZATION_ENABLED='true';
 assert.ok(!razorpayTestMode());
 assert.ok(!webhookEnabled());
 process.env.MONETIZATION_ENABLED='false';
 process.env.PAYMENT_MODE='live';
 assert.ok(!razorpayTestMode());
 assert.ok(!webhookEnabled());
 }finally{server.close()}
});
