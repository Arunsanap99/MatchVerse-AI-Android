import {useCallback,useEffect,useState} from 'react';
import {AppState,NativeModules,Platform,View} from 'react-native';
import {nativeBuildVersion} from 'expo-application';
import * as FS from 'expo-file-system/legacy';
import {getSupabaseClient,isSupabaseConfigured} from '@/lib/supabase';
import {Text} from './Typography';
import {PrimaryButton} from './Primitives';
import {ui} from './Guide';
import {availableRelease,type Release} from '@/lib/releases';
export function UpdateCard({compact=false}:{compact?:boolean}){
 const [release,set]=useState<Release|null>(null),[status,report]=useState('Checking for updates...'),[busy,lock]=useState(false);
 const check=useCallback(async(isActive:()=>boolean)=>{
  if(Platform.OS!=='android'||!isSupabaseConfigured)return;
  const db=getSupabaseClient();
  const {data,error}=await db.from('mv_releases').select('code,version,minimum,notes,url,sha256').eq('enabled',true).order('code',{ascending:false}).limit(1).maybeSingle();
  if(!isActive())return;
  if(error){report('Update service unavailable.');return;}
  const installed=Number(nativeBuildVersion);
  if(!data||installed>=data.code){set(null);report(data?'Up to date':'No published updates.');return;}
  if(!availableRelease(data,installed)){set(null);report('Update metadata could not be verified.');return;}
  set(data);report('');
 },[]);
 useEffect(()=>{
  if(Platform.OS!=='android'||!isSupabaseConfigured)return;
  let active=true;
  const isActive=()=>active;
  void check(isActive);
  const appSub=AppState.addEventListener('change',s=>{if(s==='active')void check(isActive);});
  const db=getSupabaseClient();
  const ch=db.channel('mv-releases-watch').on('postgres_changes',{event:'*',schema:'public',table:'mv_releases'},()=>{void check(isActive);}).subscribe();
  return ()=>{active=false;appSub.remove();void db.removeChannel(ch);};
 },[check]);
 if(Platform.OS!=='android'||(!release&&compact))return null;
 async function install(r:Release){
 if(busy||!FS.cacheDirectory)return;
 lock(true);
 const path=FS.cacheDirectory+'mv-'+r.code+'.apk';
 try{
 report('Downloading...');
 const task=FS.createDownloadResumable(r.url,path,{},p=>{if(p.totalBytesExpectedToWrite>0)report(Math.floor(100*p.totalBytesWritten/p.totalBytesExpectedToWrite)+'% downloaded')});
 const file=await task.downloadAsync();
 if(file?.status!==200)throw Error();
 report('Verifying download...');
 const uri=await FS.getContentUriAsync(path);
 await NativeModules.MatchTools.confirmUpdate(path,r.sha256,r.code,uri);
 report('Confirm installation in Android. If prompted, allow installs for MatchVerse and retry.');
 }catch{await FS.deleteAsync(path,{idempotent:true}).catch(()=>{});report('Update could not be downloaded, verified or opened. Retry or contact support.')}
 finally{lock(false)}
 }
 return <View style={ui.box}><Text style={ui.title}>{release?(Number(nativeBuildVersion)<release.minimum?'Update required':'Update available')+' - '+release.version:'Android updates'}</Text>
 {release&&<><Text style={ui.muted}>{release.notes}</Text><PrimaryButton disabled={busy} title={busy ? "Updating?" : "Download and verify APK"} onPress={()=>void install(release)} /></>}
 {!!status&&<Text accessibilityLiveRegion="polite" style={ui.muted}>{status}</Text>}</View>
}
