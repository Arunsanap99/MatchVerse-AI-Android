import '../dist/config/runtime.js';
import {verifyMail} from '../dist/services/notifications/mail.js';
const env=process.env;
if(env.SMTP_HOST==='smtp.gmail.com'&&env.SMTP_PORT==='587'&&env.SMTP_SECURE==='false'&&env.SMTP_USER&&env.SMTP_PASS){
 const result=await verifyMail();
 console.log('Gmail STARTTLS authentication',result.verified?'PASS':'FAIL');
}else console.log('Gmail BLOCKED',env.SMTP_PASS?'check SMTP host/user/587 STARTTLS':'missing SMTP_PASS');
if(env.PAYMENT_MODE==='test'&&env.MONETIZATION_ENABLED==='false'&&env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')&&env.RAZORPAY_KEY_SECRET){
 try{
 const r=await fetch('https://api.razorpay.com/v1/orders?count=1',{headers:{Authorization:'Basic '+Buffer.from(env.RAZORPAY_KEY_ID+':'+env.RAZORPAY_KEY_SECRET).toString('base64')},redirect:'error',signal:AbortSignal.timeout(10000)});
 console.log('Razorpay test read',r.status);await r.body?.cancel();
 }catch{console.log('Razorpay test network error')}
}else console.log('Razorpay BLOCKED missing test credentials or unsafe flags');
console.log('Webhook secret',env.RAZORPAY_WEBHOOK_SECRET?'configured':'missing');
