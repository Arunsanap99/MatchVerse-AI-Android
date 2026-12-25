import {readFileSync,existsSync} from 'node:fs';
import {parse} from 'dotenv';

// The same relative path resolves from src/config and dist/config.
const file=new URL('../../.env',import.meta.url);
const aliases:Record<string,string[]>={
 GEMINI_API_KEY:['GEMINI_KEY'], GROQ_API_KEY:['GROQ_KEY'],
 SMTP_USER:['GMAIL_USER','GMAIL_EMAIL','SMTP_USERNAME'],
 SMTP_PASS:['GMAIL_APP_PASSWORD','SMTP_APP_PASSWORD','SMTP_PASSWORD'],
 LINKEDIN_EMAIL:['LINKEDIN_USERNAME'],LINKEDIN_PASSWORD:['LINKEDIN_PASS'],
 HIREDOOR_EMAIL:['HIRE_DOOR_EMAIL','HIREDOOR_USERNAME'],HIREDOOR_PASSWORD:['HIRE_DOOR_PASSWORD','HIREDOOR_PASS'],
 SUPABASE_PUBLISHABLE_KEY:['SUPABASE_ANON_KEY']
};
export function resolveRuntime(local:Record<string,string>,host:NodeJS.ProcessEnv){
 const result:Record<string,string>={};
 for(const [key,value] of Object.entries(local)){
   if(!host[key]?.trim()&&value.trim())result[key]=value;
 }
 const development=(host.NODE_ENV||local.NODE_ENV)==='development';
 for(const [key,names] of Object.entries(aliases)){
   const pick=(input:NodeJS.ProcessEnv)=>[key,...names].map(k=>input[k]).find(v=>v?.trim());
   const value=development&&key==='GEMINI_API_KEY'?pick(local)||pick(host):pick(host)||pick(local);
   if(value)result[key]=value;
 }
 return result;
}
const local=existsSync(file)?parse(readFileSync(file)):{};
Object.assign(process.env,resolveRuntime(local,process.env));
