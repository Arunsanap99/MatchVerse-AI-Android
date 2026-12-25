import {Alert,Clipboard,Linking,Platform,Pressable,View} from 'react-native';
import {Text} from './Typography';
import {ui} from './Guide';
import {useEffect,useState} from 'react';
import {getSupabaseClient,isSupabaseConfigured} from '@/lib/supabase';
const official='matchverseai.support@gmail.com';
export function Contact({topic}:{topic:string}){
 const [email,set]=useState(official);
 useEffect(()=>{
 let active=true;
 if(isSupabaseConfigured)void getSupabaseClient().from('mv_public_config').select('support_email').eq('id',1).maybeSingle().then(({data})=>{
 const value=data?.support_email;
 if(active&&typeof value==='string'&&/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(value))set(value)
 });
 return ()=>{active=false}
 },[]);
 async function copy(){
 try{if(Platform.OS==='web')await navigator.clipboard.writeText(email);else Clipboard.setString(email);Alert.alert('Email copied',email)}
 catch{Alert.alert('Select and copy this address',email)}
 }
 return <View style={{padding:14,marginVertical:10,borderRadius:16,backgroundColor:'#F1F5F9',gap:10}}>
 <Pressable accessibilityRole="link" onPress={()=>void Linking.openURL('mailto:'+email+'?subject='+encodeURIComponent('MatchVerse AI - '+topic)).catch(()=>Alert.alert('Open your email app',email))}>
 <Text style={ui.link}>Contact Support</Text><Text selectable style={ui.muted}>{email}</Text>
 </Pressable>
 <Pressable accessibilityRole="button" hitSlop={6} onPress={copy}><Text style={ui.link}>Copy Email</Text></Pressable>
 </View>
}
