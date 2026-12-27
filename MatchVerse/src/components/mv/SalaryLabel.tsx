import {Text} from './Typography';

export function SalaryLabel({value}:{value?:string|null}) {
  const salary=value?.trim();
  return <Text style={{color:salary?'#08776c':'#52667f',fontSize:12,fontWeight:salary?'700':'400',lineHeight:17}}>
    {salary || 'Salary not disclosed'}
  </Text>;
}
