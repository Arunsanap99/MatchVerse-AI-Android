import {extractResumeProfileFromText} from './matchingEngine.js';

// Only month-resolved work entries. Do not double count concurrent employment.
export function employmentYears(text:string, now=new Date()){
 const months='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
 const today=now.getUTCFullYear()*12+now.getUTCMonth();
 function month(value:string){
 if(/^(?:present|current|now)$/i.test(value))return today;
 const m=value.match(/^([a-z]+|\d{1,2})[\s./-]+((?:19|20)\d\d)$/i);
 if(!m)return NaN;
 const index=/^\d/.test(m[1])?Number(m[1])-1:months.indexOf(m[1].toLowerCase().slice(0,3));
 return index<0||index>=12?NaN:Number(m[2])*12+index;
 }
 const dates=/\b((?:[a-z]{3,9}|\d{1,2})[\s./-]+(?:19|20)\d\d)\s*(?:-|to|\u2013|\u2014)\s*((?:[a-z]{3,9}|\d{1,2})[\s./-]+(?:19|20)\d\d|present|current|now)\b/gi;
 const covered=new Set<number>();let work=false;
 for(const raw of text.split(/\r?\n/)){
 const line=raw.trim().toLowerCase();
 if(/^(?:(?:professional|relevant|work|employment|career)\s+)?(?:history|experience|employment)\s*:?$/.test(line))work=true;
 if(/^(?:education|skills|academic|certifications?|projects?|volunteer|awards|training|courses|summary|references)\b/.test(line))work=false;
 if(!work&&!/\b(engineer|analyst|manager|associate|developer|specialist|designer|consultant|intern|technician)\b/.test(line))continue;
 if(/\b(school|degree|university|student|college|graduation|bachelor|master|diploma)\b/.test(line))continue;
 for(const match of line.matchAll(dates)){
 const a=month(match[1]),b=month(match[2]);
 if(!(a>=today-12*60&&b<=today&&a<b))continue;
 for(let i=a;i<b;i++)covered.add(i);
 }
 }
 return Math.floor(covered.size/12);
}
const skillNames=['accounting','bookkeeping','financial analysis','financial reporting','recruiting','talent acquisition','salesforce','project management','customer service','customer support','supply chain','business development','operations management','data analysis','digital marketing','content writing','technical writing','agile','scrum','stakeholder management','risk management','business analysis','statistics','data visualization','jira','sap','oracle','autocad','photoshop','procurement','inventory management','human resources','payroll','lead generation','public speaking','copywriting','social media','quality control','budgeting'];
const terms=skillNames.map(name=>({name,pattern:new RegExp('\\b'+name+'\\b','i')}));
export function analyzeResume(text:string){
 const p=extractResumeProfileFromText(text);
 const extra=terms.filter(({pattern})=>pattern.test(text)).map(t=>t.name);
 p.skills=[...new Set([...p.skills,...extra])];
 if(!p.experienceYears)p.experienceYears=employmentYears(text);
 return p;
}