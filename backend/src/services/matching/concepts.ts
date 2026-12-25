import {semantic} from './matchingEngine.js'
// Local concept vectors. Related skills improve ranking without claiming an exact skill match.
const groups:Record<string,string[]>={
 frontend:['frontend','react','vue','angular','css','javascript','web ui'],
 backend:['backend','spring boot','nodejs','django','fastapi','microservices','server side'],
 mobile:['mobile','android','ios','react native','flutter','kotlin','swift'],
 cloud:['cloud','aws','gcp','azure','kubernetes','devops','site reliability','sre','terraform'],
 analytics:['analytics','data analyst','business intelligence','tableau','power bi','pandas'],
 design:['ux','ui design','product design','figma','interaction design','prototyping'],
 ai:['ai','machine learning','nlp','deep learning','pytorch','tensorflow','llm','data science'],
 quality:['qa','test automation','selenium','playwright','automated testing','cypress'],
 security:['cybersecurity','information security','security engineer','application security','soc analyst']
}
const names=Object.keys(groups)
const vectors=new Map<string,number[]>()
export function vector(text:string){
 const input=' '+semantic(text).replace(/[^a-z0-9+#]+/g,' ')+' '
 return names.map(k=>Math.min(3,groups[k].filter(w=>input.includes(' '+w+' ')).length))
}
export function concepts(text:string){
 const key=text.slice(0,1800)
 const prev=vectors.get(key)
 if(prev)return prev
 if(vectors.size>=2000)vectors.delete(vectors.keys().next().value!)
 const result=vector(key)
 vectors.set(key,result)
 return result
}
export function similarity(a:number[],b:number[]){
 const common=names.filter((_,i)=>a[i]&&b[i])
 const norm=Math.hypot(...a)*Math.hypot(...b)
 return {common,score:norm?a.reduce((sum,x,i)=>sum+x*b[i],0)/norm:0}
}
export function relatedSearch(terms:string[],hay:string,title:string){
 const role=concepts(title)
 const query=vector(terms.join(' '))
 if(similarity(query,role).score<0.55)return false
 const literal=semantic(hay)
 return terms.every(t=>['job','jobs','a','the','in','for','and','roles','engineer','developer'].includes(t)||literal.includes(t)||similarity(vector(t),role).score>0)
}
