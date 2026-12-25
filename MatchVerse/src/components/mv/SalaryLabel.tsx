import {Text} from './Typography';
import {COLORS as C} from '@/constants/mockData';

export function SalaryLabel({value}:{value?:string|null}) {
  const amount=value?.trim();
  return <Text style={{color:amount?'#08776C':C.slateText,fontSize:12,fontWeight:amount?'700':'500',lineHeight:17}}>
    {amount || 'Salary not disclosed'}
  </Text>;
}
