import {analyzeResume as parse} from '../src/services/matching/evidence.ts';
// Read-only, pinned evaluation split. Keep all resume text in memory, print aggregates only.
import {eligible,scoreJobMatch} from '../src/services/matching/matchingEngine.ts';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
const r=await fetch('https://huggingface.co/datasets/cnamuangtoun/resume-job-description-fit/resolve/08978e21714984bb417547d2c0f9b477f5298163/test.csv');
assert(r.ok);
const csv=await r.text();
assert(csv.startsWith('resume_text,job_description_text,label'));
function* records(){
 let field='',row=[],quote=false;
 for(let i=csv.indexOf('\n')+1;i<=csv.length;i++){
 const c=csv[i]??'\n';
 if(c==='"'){if(quote&&csv[i+1]==='"'){field+='"';i++}else quote=!quote}
 else if(!quote&&c===','){row.push(field);field=''}
 else if(!quote&&c==='\n'){row.push(field.trim());if(row.length===3)yield row;else assert(row.length===1&&!row[0]);field='';row=[]}
 else field+=c;
 }
}
const byJob=new Map(),byResume=new Map(),times=[],classes={},distribution={};let missing=0,blocked=0,accepted=0,falsePositive=0,positive=0,lost=0;
for(const [resume,desc,label] of records()){
 const l=label.trim().toLowerCase();classes[l]=(classes[l]||0)+1;
 const t=performance.now();const p=parse(resume);
 const pass=p.skills.length>0&&eligible(p.experienceYears,false,false,desc,'',p.education,0);
 if(!p.skills.length)missing++;else if(!pass)blocked++;
 if(l==='good fit'){positive++;if(!pass)lost++}
 let s=-1;
 if(pass){
 const j={title:'',id:'evaluation',companyName:'',skills:[],remote:false,location:null,descriptionText:desc};
 s=scoreJobMatch({...p,targetRoles:[],preferredLocations:[],remoteOnly:false},j).score;
 if(s>=55){accepted++;if(l==='no fit')falsePositive++}
 }
 times.push(performance.now()-t);
 for(const [map,key] of [[byJob,desc],[byResume,resume]]){
 if(!map.has(key))map.set(key,[]);
 map.get(key).push([['no fit','potential fit','good fit'].indexOf(l),s])
 }
}
console.log({classes});
assert(Object.keys(classes).every(k=>['no fit','potential fit','good fit'].includes(k)));
function rank(map){let n=0,agree=0,tie=0,groups=0;for(const arr of map.values()){if(new Set(arr.map(x=>x[0])).size<2)continue;groups++;for(let i=0;i<arr.length;i++)for(let j=0;j<i;j++){
const d=arr[i][0]-arr[j][0];if(!d)continue;n++;const delta=arr[i][1]-arr[j][1];if(!delta)tie++;else if(delta*d>0)agree++
}}return {groups,comparisons:n,tie,concordance:n?(agree+tie/2)/n:null}}
times.sort((a,b)=>a-b);console.log(JSON.stringify({pairs:times.length,missing,blocked,acceptedAt55:accepted,noFitAt55:falsePositive,positive,goodFitSuppressed:lost,withinJob:rank(byJob),withinResume:rank(byResume),p50ms:times[Math.floor(times.length*.5)],p95ms:times[Math.floor(times.length*.95)]},null,2));