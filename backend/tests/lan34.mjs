import https from 'node:https';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
const folder=join(process.env.LOCALAPPDATA,'MatchVerseAdminTLS');
const ip=readFileSync(join(folder,'ip'),'utf8').trim();
const ca=readFileSync('D:/MVBuild-287ff4/app/android/app/src/main/res/raw/mvlocal.pem');
function get(path){
 return new Promise((resolve,reject)=>{
 const req=https.get('https://'+ip+':5443/'+path,{ca,timeout:12000},res=>{assert.ok(res.socket.authorized);res.resume();resolve(res.statusCode)});
 req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('timeout')))
 })
}
assert.equal(await get('health'),200);
console.log('PASS trusted LAN TLS /health');
for(const path of ['me','permissions','overview','users','reports','sources','catalog','scans','scans/control','jobs','events','diagnostics','billing','transactions','content','support','email','delivery','intelligence','releases','request-id']){
 const status=await get('api/v1/admin/'+path);console.log(path,status);assert.equal(status,401)
}
console.log('PASS 21 protected reads denied without a session');
