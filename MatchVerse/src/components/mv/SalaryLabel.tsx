import {Text} from './Typography';

export function SalaryLabel({value}:{value?:string|null}) {
  const salary=value?.trim();
  if (!salary) return null;
  return <Text style={{color:'#08776c',fontSize:12,fontWeight:'700',lineHeight:17}}>
    {salary}
  </Text>;
}
