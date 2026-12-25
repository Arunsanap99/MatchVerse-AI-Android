const {JWT}=require('google-auth-library');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const env=require('dotenv').parse(readFileSync(path.join(root,'.env')));
const project=env.FIREBASE_PROJECT_ID;
async function verify(){
 const key=JSON.parse(readFileSync(path.resolve(root,env.GOOGLE_APPLICATION_CREDENTIALS),'utf8'));
 if(project!=='matchverse-ai-da83c'||key.project_id!==project||key.type!=='service_account')throw Error();
 for(const scope of ['firebase.messaging','firebase.readonly']){
 const {token}=await new JWT({email:key.client_email,key:key.private_key,scopes:['https://www.googleapis.com/auth/'+scope]}).getAccessToken();
 const dry=scope==='firebase.messaging';
 const res=await fetch(dry?'https://fcm.googleapis.com/v1/projects/'+project+'/messages:send':'https://firebase.googleapis.com/v1beta1/projects/'+project+'/androidApps?pageSize=100',{redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(dry?{method:'POST',body:JSON.stringify({validate_only:true,message:{topic:'matchverse_configuration_check',data:{probe:'configuration'}}})}:{})});
 const data=await res.json();
 console.log(scope,res.status,data.error?.status,data.error?.details?.[0]?.reason);
 if(!res.ok)process.exitCode=1;
 if(!dry&&res.ok)console.log('matching Android registrations',(data.apps||[]).filter(a=>a.packageName==='ai.matchverse.careers').length);
 }
}
verify().catch(e=>{console.log('verification failed',e.response?.status,e.code && typeof e.code==='string'?e.code.slice(0,25):'check setup');process.exitCode=1});