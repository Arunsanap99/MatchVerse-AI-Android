import {useEffect,useState} from 'react';
import {NativeModules,Platform,Pressable,View} from 'react-native';
import {nativeBuildVersion} from 'expo-application';
import * as FS from 'expo-file-system/legacy';
import {getSupabaseClient,isSupabaseConfigured} from '@/lib/supabase';
import {Text} from './Typography';
import {ui} from './Guide';
import {availableRelease,type Release} from '@/lib/releases';
export function UpdateCard({compact=false}:{compact?:boolean}){
 const [release,set]=useState<Release|null>(null),[status,report]=useState('Checking for updates...'),[busy,lock]=useState(false);
 useEffect(()=>{
 if(Platform.OS!=='android'||!isSupabaseConfigured)return;
 let active=true;
 const db=getSupabaseClient();
 void db.from('mv_releases').select('code,version,minimum,notes,url,sha256').eq('enabled',true).order('code',{ascending:false}).limit(1).maybeSingle().then(({data,error})=>{
 if(!active)return;
 if(error)return report('Update service unavailable.');
 if(!data)return report('No published updates.');
 if(Number(nativeBuildVersion)>=data.code)return report('Up to date');
 if(!availableRelease(data,Number(nativeBuildVersion)))return report('Update metadata could not be verified.');
 set(data);report('Update available');
 });
 return ()=>{active=false}
 },[]);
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
 {release&&<><Text style={ui.muted}>{release.notes}</Text><Pressable disabled={busy} onPress={()=>void install(release)}><Text style={ui.link}>Download and verify APK</Text></Pressable></>}
 {!!status&&<Text accessibilityLiveRegion="polite" style={ui.muted}>{status}</Text>}</View>
}
