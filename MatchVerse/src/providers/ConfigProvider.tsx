import React,{createContext,useContext,useEffect,useRef,useState} from 'react';
import {AppState,Pressable,View,Image,TextInput} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {router} from 'expo-router';
import {getAccessToken,getSupabaseClient} from '@/lib/supabase';
import {useAuth} from '@/providers/AuthProvider';
import {ui} from '@/components/mv/ui';
import {Text} from '@/components/mv/Typography';

export type Release={preview?:boolean;key:string;version:number;ends_at:string|null;payload:Record<string,string|number>};
type Snapshot={testCheckout?:boolean;revision:number;now:string;next:string|null;items:Release[]};
const empty:Release[]=[];
const Config=createContext(empty);
const Checkout=createContext(false);
const api=(process.env.EXPO_PUBLIC_API_BASE_URL||process.env.EXPO_PUBLIC_ADMIN_API||'').replace(/\/+$/,'');
export function ConfigProvider({children}:{children:React.ReactNode}){
  const account=useAuth().user?.id;
  const [current,set]=useState<{account:string;items:Release[];checkout:boolean}>();
  useEffect(()=>{
    if(!account||!api.startsWith('https://'))return;
    const storage='mv-config-v1:'+account;
    let active=true,seq=0,latest=-1,lastTime=0;
    let timer:ReturnType<typeof setTimeout>|undefined, retry:ReturnType<typeof setTimeout>|undefined;
    let inflight:AbortController|undefined;
    let delay=1500;
    function accept(data:Snapshot,offline:boolean){
      const time=Date.parse(data.now);
      if(!active||!Number.isSafeInteger(data.revision)||!Number.isFinite(time)||!Array.isArray(data.items)||
        data.revision<latest||(data.revision===latest&&time<lastTime))return;
      if(offline && Date.now()-time>86400000)return;
      const now=offline?Date.now():time;
      const items=data.items.filter(x=>typeof x?.key==='string'&&x.payload&&(!x.ends_at||Date.parse(x.ends_at)>now));
      const boundary=Math.min(...[data.next,...items.map(x=>x.ends_at)].map(x=>Date.parse(x||'')).filter(x=>x>now));
      latest=data.revision;lastTime=time;
      set(old=>old&&old.account===account&&old.checkout===!!data.testCheckout&&JSON.stringify(old.items)===JSON.stringify(items)?old:{account:account!,items,checkout:!!data.testCheckout});
      clearTimeout(timer);
      if(Number.isFinite(boundary))timer=setTimeout(()=>{
        if(!active)return;
        if(boundary-now>2147482900){void sync();return}
        set(old=>old&&old.account===account?{...old,items:old.items.filter(x=>!x.ends_at||Date.parse(x.ends_at)>boundary)}:old);
        void sync();
      },Math.min(2147483000,boundary-now+50));
    }
    async function sync(){
      if(!active)return;
      const n=++seq;
      clearTimeout(retry);
      inflight?.abort();
      const ctrl=new AbortController();inflight=ctrl;
      const timeout=setTimeout(()=>ctrl.abort(),15000);
      try{
        const token=await getAccessToken();
        if(!token||!active||n!==seq)return;
        const response=await fetch(api+'/api/v1/candidate/configuration',{headers:{Authorization:'Bearer '+token},signal:ctrl.signal,redirect:'error'});
        if(!response.ok)throw Error('Config unavailable');
        const data:Snapshot=await response.json();
        if(!active||n!==seq||data.revision<latest||Date.parse(data.now)<lastTime)return;
        accept(data,false);
        delay=1500;
        await AsyncStorage.setItem(storage,JSON.stringify(data));
      }catch{
        if(active&&n===seq){retry=setTimeout(()=>void sync(),delay);delay=Math.min(delay*2,60000)}
      }finally{clearTimeout(timeout)}
    }
    void AsyncStorage.getItem(storage).then(s=>{if(s&&active&&latest<0)accept(JSON.parse(s),true)}).catch(()=>{});
    void sync();
    const sb=getSupabaseClient();
    const channel=sb.channel('mv-published-'+account).on('postgres_changes',{event:'UPDATE',schema:'public',table:'mv_config_signal'},event=>{
      if(Number(event.new.revision)>latest)void sync();
    }).subscribe(status=>{if(status==='SUBSCRIBED')void sync()});
    const fallback=setInterval(()=>{if(AppState.currentState==='active'&&Date.now()-lastTime>60000)void sync()},60000);
    const foreground=AppState.addEventListener('change',s=>{if(s==='active')void sync()});
    return ()=>{active=false;clearInterval(fallback);seq++;clearTimeout(timer);clearTimeout(retry);inflight?.abort();foreground.remove();void sb.removeChannel(channel)};
  },[account]);
  return <Checkout.Provider value={!!current&&current.account===account&&current.checkout}><Config.Provider value={current&&current.account===account?current.items:empty}>{children}</Config.Provider></Checkout.Provider>;
}
export function useEnabled(key:string){
  return !useContext(Config).some(x=>(x.key==='feature:'+key||x.key==='feature:maintenance')&&x.payload.access==='disabled');
}
function CouponDetails({coupon}:{coupon:Release}){
  const p=coupon.payload;
  const amount=p.discount==='percent'?p.value+'% off':'INR '+(Number(p.value)/100).toFixed(2)+' off';
  return <View style={{padding:12,gap:4,borderRadius:10,backgroundColor:'#e6f6f2',borderColor:'#9bcfc3',borderWidth:1}}>
    <Text style={{fontWeight:'700',color:'#075c55'}}>{amount}</Text>
    <Text style={ui.muted}>Coupon code</Text>
    <Text selectable style={ui.title}>{coupon.key.slice(7).toUpperCase()}</Text>
    {Number(p.minimum)>0&&<Text style={ui.muted}>Minimum spend INR {(Number(p.minimum)/100).toFixed(2)}</Text>}
    {p.eligibility==='first'&&<Text style={ui.muted}>First purchase only</Text>}
  </View>;
}

export function PublishedCards({slot}:{slot:'home'|'profile'|'matches'|'plans'}){
  const checkout=useContext(Checkout);
  const items=useContext(Config);
  const plans=items.filter(x=>x.key.startsWith('plan:'));
  const coupons=items.filter(x=>x.key.startsWith('coupon:'));
  const cards=items.filter(x=>slot==='plans'&&x.key.startsWith('plan:')||
    x.key.startsWith('offer:')&&x.payload.placement===slot&&(x.payload.plan==='free'||plans.some(p=>p.key==='plan:'+x.payload.plan))&&
    (!x.payload.coupon||items.some(c=>c.key==='coupon:'+x.payload.coupon&&c.payload.plan===x.payload.plan)))
    .sort((a,b)=>Number(b.payload.priority)-Number(a.payload.priority));
  if(!cards.length&&slot!=='plans')return null;
  return <View style={{gap:10}}>
    {slot==='plans'&&<View style={{backgroundColor:'#e3f7f2',borderRadius:16,padding:14,flexDirection:'row',justifyContent:'space-between'}}>
      <Text style={{color:'#075c55',fontWeight:'700'}}>Current plan</Text><Text style={{color:'#075c55',fontWeight:'700'}}>Free</Text>
    </View>}
    {slot==='plans'&&coupons.filter(c=>c.payload.plan==='free'&&!plans.some(p=>p.key==='plan:free')&&!cards.some(o=>o.payload.coupon===c.key.slice(7))).map(c=>
      <View key={c.key} style={ui.box}><Text style={ui.title}>{c.payload.name}</Text><CouponDetails coupon={c}/></View>)}
    {cards.map(({key,payload:p,preview})=><View key={key} style={ui.box}>
    <Text style={{color:'#08776c',fontWeight:'700'}}>{preview!==false?'Test preview':key.startsWith('plan:')?'Free plan':'Offer'}{p.badge?'  /  '+p.badge:''}</Text>
    <Text style={{fontSize:18,fontWeight:'700',color:'#162b4a'}}>{p.name}</Text>
    {!!p.description&&<Text style={{color:'#475569'}}>{p.description}</Text>}
    {key.startsWith('plan:')?<><Text style={{fontWeight:'700',color:'#2563eb'}}>{Number(p.price)>0?'INR '+(Number(p.price)/100).toFixed(2)+' / '+String(p.cadence):'Free'}</Text>
      {Number(p.original)>0&&<Text style={{textDecorationLine:'line-through'}}>INR {(Number(p.original)/100).toFixed(2)}</Text>}
      {!!p.benefits&&<Text>{p.benefits}</Text>}{!!p.trialDays&&<Text>{p.trialDays} day trial</Text>}
      {coupons.filter(c=>c.payload.plan===key.slice(5)).map(c=><CouponDetails key={c.key} coupon={c}/>)}
      {checkout&&preview!==false&&Number(p.price)>0&&<PreviewCheckout plan={key} />}</>:<>
      {coupons.filter(c=>c.key==='coupon:'+p.coupon&&c.payload.plan===p.plan).map(c=><CouponDetails key={c.key} coupon={c}/>)}
      {slot!=='plans'&&p.plan!=='free'&&<Pressable accessibilityRole="button" style={{paddingVertical:13}} onPress={()=>router.push('/settings')}><Text style={{color:'#174eb8'}}>View plans</Text></Pressable>}</>}
  </View>)}</View>;
}

export function FeatureGate({name,children}:{name:string;children:React.ReactNode}){
  const enabled=useEnabled(name);
  if(enabled)return <>{children}</>;
  return <View style={{flex:1,backgroundColor:'white',justifyContent:'center',padding:32}}>
    <Text style={{fontSize:18,color:'#162b4a'}}>Temporarily unavailable</Text>
    <Pressable accessibilityRole="button" style={{paddingVertical:18}} onPress={()=>router.replace('/home')}>
      <Text style={{color:'#174eb8'}}>Return home</Text>
    </Pressable>
  </View>;
}

function PreviewCheckout({plan}:{plan:string}){
  const [code,setCode]=useState(''),[busy,wait]=useState(false),[message,notify]=useState('');
  const [receipt,save]=useState<{id:string;amount:number;imageUrl:string}>();
  const lock=useRef(false);
  async function run(){
    if(lock.current)return;
    lock.current=true;wait(true);
    try{
      const token=await getAccessToken();
      if(!token)throw Error('Sign in again.');
      const result=await fetch(api+'/api/v1/razorpay/preview'+(receipt?'/'+receipt.id:''),{
        method:receipt?'GET':'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:receipt?undefined:JSON.stringify({plan,coupon:code.trim().toLowerCase()||undefined})});
      if(!result.ok)throw Error(result.status===409?'Check coupon, price and eligibility.':'Test checkout unavailable for this account.');
      const data=await result.json();
      if(data.mode!=='test')throw Error('Test mode required.');
      if(!receipt){save(data);notify('Test QR only. No live payment.')}
      else if(data.verified_at)notify('Verified test access until '+new Date(data.access_until).toLocaleString());
      else if(Date.parse(data.closes_at)<=Date.now()){save(undefined);notify('Test reservation expired.')}
      else notify('Awaiting verified test payment.');
    }catch(e){notify(e instanceof Error?e.message:'Test provider unavailable.')}
    finally{lock.current=false;wait(false)}
  }
  return <View style={{gap:8}}>
    {!receipt&&<TextInput placeholder="Optional test coupon" autoCapitalize="characters" value={code} onChangeText={setCode} accessibilityLabel="Optional test coupon" style={ui.field}/>}
    {!!receipt&&<><Text>Sandbox total INR {(receipt.amount/100).toFixed(2)}</Text><Image source={{uri:receipt.imageUrl}} style={{aspectRatio:1,width:'100%',maxWidth:220,alignSelf:'center'}} resizeMode="contain"/></>}
    <Pressable accessibilityRole="button" disabled={busy} onPress={()=>void run()} style={{padding:14,borderRadius:12,backgroundColor:'#2563eb'}}>
      <Text style={{color:'white'}}>{busy?'Checking...':receipt?'Check test receipt':'Request sandbox QR'}</Text>
    </Pressable>
    {!!message&&<Text accessibilityRole="alert">{message}</Text>}
  </View>
}
