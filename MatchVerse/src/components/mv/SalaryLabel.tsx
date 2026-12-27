import {Text} from './Typography';


export function SalaryLabel({value}:{value?:string|null}) {
  const raw=value?.trim();
  const amount=raw && /[0-9]/.test(raw) ? raw : null;
  return <Text style={{alignSelf:'flex-start',maxWidth:'100%',backgroundColor:amount?'#e2f8f2':'transparent',borderRadius:8,paddingHorizontal:amount?8:0,paddingVertical:amount?4:0,color:amount?'#076858':'#52667f',fontSize:12,fontWeight:amount?'700':'400',lineHeight:17}}>
    {amount || raw || 'Salary not disclosed'}
  </Text>;
}
