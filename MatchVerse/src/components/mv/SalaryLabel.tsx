import {Text} from './Typography';

export function SalaryLabel({value}:{value?:string|null}) {
  const salary=value?.trim();
  if (!salary) return null;
  return <Text style={{color:'#0F172A',fontSize:14,fontWeight:'700',lineHeight:19,fontVariant:['tabular-nums']}}>
    {salary}
  </Text>;
}
