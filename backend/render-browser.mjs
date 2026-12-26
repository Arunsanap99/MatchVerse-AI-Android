// Render's native Node build does not use the Docker image's browser directory.
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
if(process.platform==='linux' && process.env.RENDER==='true' && process.env.PLAYWRIGHT_BROWSERS_PATH!=='/opt/mv-browsers'){
  const require=createRequire(import.meta.url);
  const cli=join(dirname(require.resolve('playwright/package.json')),'cli.js');
  const result=spawnSync(process.execPath,[cli,'install','--only-shell','chromium'],{
    stdio:'inherit',timeout:180000,env:{...process.env,PLAYWRIGHT_BROWSERS_PATH:'0'}
  });
  if(result.status!==0)console.warn('Optional Chromium install failed. Native feeds remain available.');
}