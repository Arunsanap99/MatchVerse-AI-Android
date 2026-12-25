export type Release={code:number;minimum:number;version:string;sha256:string;url:string;notes:string};
export function availableRelease(r:Release,current:number){
 try{
 const url=new URL(r.url);
 return Number.isSafeInteger(current)&&current>0&&Number.isSafeInteger(r.code)&&r.code>current&&Number.isSafeInteger(r.minimum)&&r.minimum>0&&r.minimum<=r.code&&url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&/^[0-9a-f]{64}$/i.test(r.sha256);
 }catch{return false}
}
