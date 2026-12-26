// Discover candidates only. A sitemap entry alone must never publish a job.
import {writeFile,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
const destination=new URL('../../artifacts/jazzhr-discovery.json',import.meta.url);
let previous=[];
try{previous=JSON.parse(await readFile(destination,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
const seen=new Set(previous.map(r=>r.identifier)), found=new Map();
for(let page=0;page<5;page++){
 const response=await fetch('https://app.jazz.co/feeds/google/xml/'+page,{redirect:'error',headers:{'user-agent':'MatchVerse-Bot/0.1'},signal:AbortSignal.timeout(45000)});
 if(!response.ok)throw Error('Sitemap HTTP '+response.status);
 const xml=await response.text();
 if(!xml.includes('<urlset'))throw Error('Unexpected sitemap');
 for(const [,identifier,title] of xml.matchAll(/<loc>https:\/\/([a-z0-9][a-z0-9-]{0,61}[a-z0-9])\.applytojob\.com\/apply\/[A-Za-z0-9]+\/([^?<#/]+)/g)){
   const row=found.get(identifier)??{provider:'jazzhr',identifier,url:'https://'+identifier+'.applytojob.com/apply',listings:0,priority:0};
   row.listings++;
   row.priority=Math.max(row.priority,(/india|bengaluru|bangalore|hyderabad|gurgaon|mumbai|pune/i.test(title)?16:0)+(/intern\b|fresher|entry-level|junior|graduate/i.test(title)?4:0)+(/software|engineer|developer|data-|remote/i.test(title)?2:0));
   found.set(identifier,row);
 }
 console.log(page,found.size);
 await delay(2500);
}
const rows=[...found.values()].sort((a,b)=>b.priority-a.priority||b.listings-a.listings);
if(!rows.length)throw Error('No employer links');
await writeFile(destination,JSON.stringify(rows));
console.log('Unique ATS tenants',rows.length,'new to discovery index',rows.filter(x=>!seen.has(x.identifier)).length,'priority sample',rows.slice(0,18).map(x=>x.identifier));
