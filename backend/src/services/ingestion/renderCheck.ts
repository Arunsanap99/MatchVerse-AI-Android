import {readFile} from 'node:fs/promises';
import {readGreenhouse,closeBoardBrowser} from './adapters/chromiumBoard.js';

export const browserCheck = {state:'inactive', peakMiB:0, rows:0, limitMiB:0};
async function memory(name:string){
  const value=Number((await readFile('/sys/fs/cgroup/memory.'+name,'utf8')).trim());
  if(!Number.isFinite(value))throw Error('No measurable cgroup');
  return Math.ceil(value/1048576);
}
export async function checkBrowser(){
  browserCheck.state='checking';
  if(process.env.RENDER==='true'&&!process.env.PLAYWRIGHT_BROWSERS_PATH)process.env.PLAYWRIGHT_BROWSERS_PATH='0';
  const sample=async()=>{browserCheck.peakMiB=Math.max(browserCheck.peakMiB,await memory('current'))};
  let timer:ReturnType<typeof setInterval>|undefined;
  try {
    browserCheck.limitMiB=Math.min(512,await memory('max').catch(()=>512));
    await sample();
    if(browserCheck.peakMiB+240>browserCheck.limitMiB){browserCheck.state='low headroom';return}
    timer=setInterval(()=>void sample().catch(()=>{}),100);
    const result=await readGreenhouse('https://boards-api.greenhouse.io/v1/boards/druva/jobs?content=true');
    await sample();
    browserCheck.rows=result.jobs.length;
    browserCheck.state=result.jobs.length&&browserCheck.peakMiB<browserCheck.limitMiB-48?'verified':'insufficient margin';
  }catch(error){
    const message=error instanceof Error?error.message:'';
    browserCheck.state=/executable doesn.t exist/i.test(message)?'missing browser':
      /shared libraries|dependencies/i.test(message)?'missing library':
      /launch/i.test(message)?'launch failed':/Board unavailable|page.goto/.test(message)?'feed unavailable':'unavailable';
  }
  finally{clearInterval(timer);await closeBoardBrowser()}
}
