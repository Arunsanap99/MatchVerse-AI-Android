import {useEffect,useState} from 'react';
import {fetchJson} from './lib/api';
const base='/api/v1/admin/releases';
export function ReleaseSettings(){
 const [email,set]=useState('matchverseai.support@gmail.com'),[status,report]=useState(''),[items,list]=useState<{code:number;version:string;enabled:boolean}[]>([]);
 async function refresh(){
 try{const data=await fetchJson<{email:string;items:typeof items}>(base);set(data.email);list(data.items)}
 catch{report('Cannot read release settings. Check API access and migration 0012.')}
 }
 useEffect(()=>{void refresh()},[]);
 async function save(endpoint:string,body:unknown){
 try{await fetchJson(base+endpoint,{method:endpoint?'PUT':'POST',body});report(endpoint?'Contact saved':'Draft saved. No release was published.');await refresh()}
 catch{report('Save failed. Check permissions, version code and field values.')}
 }
 return <section><h3>Support contact and Android releases</h3>
 <a href={'mailto:'+email+'?subject=MatchVerse%20Support'}>{email}</a>
 <button onClick={()=>void navigator.clipboard.writeText(email).then(()=>report('Copied')).catch(()=>report('Copy unavailable'))}>Copy Email</button>
 <form onSubmit={e=>{e.preventDefault();void save('/support',{email:new FormData(e.currentTarget).get('email')})}}>
 <input key={email} name="email" aria-label="Support email" type="email" placeholder="matchverseai.support@gmail.com" defaultValue={email} required/><button>Save contact</button></form>
 <details><summary>New APK draft</summary><form onSubmit={e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));void save('',{...data,code:Number(data.code),minimum:Number(data.minimum)})}}>
 {([['version','e.g. 1.0.1'],['code','e.g. 3'],['minimum','e.g. 1'],['url','https://github.com/.../app.apk'],['sha256','64-character SHA-256 hex'],['notes','Release changelog notes']] as const).map(([name,ph])=><label key={name}>{name}<input name={name} placeholder={ph} required/></label>)}<button>Save draft</button></form></details>
 {items.map(i=><p key={i.code}>{i.version} ({i.code}) {i.enabled?'Available':'Draft'}</p>)}<p role="status">{status}</p></section>
}
