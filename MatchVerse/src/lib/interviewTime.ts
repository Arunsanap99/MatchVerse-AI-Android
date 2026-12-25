export function localInterviewDate(input:string){
 const match=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(input);
 if(!match)return new Date(NaN);
 const [y,m,d,h,min]=match.slice(1).map(Number);
 const result=new Date(y,m-1,d,h,min);
 return result.getFullYear()===y&&result.getMonth()===m-1&&result.getDate()===d&&result.getHours()===h&&result.getMinutes()===min?result:new Date(NaN)
}
