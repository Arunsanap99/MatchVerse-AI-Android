import {AppState} from 'react-native';
import {base,clearAdminReads} from './adminNative';
import {getAccessToken} from './supabase';

// One owner connection across screen transitions. Never send row contents.
const listeners=new Set<()=>void>();
let revision='';
let task:AbortController|undefined;
let timer:ReturnType<typeof setTimeout>|undefined;
let idle:ReturnType<typeof setTimeout>|undefined;
let sub:ReturnType<typeof AppState.addEventListener>|undefined;

function stop(){
  clearTimeout(timer);
  task?.abort();
  task=undefined;
}
async function poll(){
  if(task || !listeners.size || AppState.currentState!=='active')return;
  const ctrl=new AbortController();
  task=ctrl;
  const limit=setTimeout(()=>ctrl.abort(),21000);
  let delay=350;
  try{
    const token=await getAccessToken();
    if(!token||ctrl.signal.aborted)throw Error();
    const response=await fetch(base+'/api/v1/admin/configuration/changes?since='+encodeURIComponent(revision),{
      headers:{Authorization:'Bearer '+token},signal:ctrl.signal,redirect:'error',
    });
    if(!response.ok)throw Error();
    const next=(await response.json()).revision;
    if(typeof next!=='string'||!next)throw Error();
    if(task!==ctrl)return;
    const changed=revision && next!==revision;
    revision=next;
    if(changed){
      clearAdminReads();
      listeners.forEach(fn=>fn());
    }
  }catch{delay=30000}
  finally{
    clearTimeout(limit);
    if(task===ctrl){
      task=undefined;
      timer=setTimeout(()=>{timer=undefined;void poll()},delay);
    }
  }
}
export function watchAdminChanges(onChange:()=>void){
  clearTimeout(idle);
  listeners.add(onChange);
  sub??=AppState.addEventListener('change',state=>{
    stop();timer=undefined;
    if(state==='active')void poll();
  });
  if(!timer)void poll();
  return ()=>{
    listeners.delete(onChange);
    if(!listeners.size)idle=setTimeout(()=>{
      stop();timer=undefined;sub?.remove();sub=undefined;
    },1500);
  };
}
