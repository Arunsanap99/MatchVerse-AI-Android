import {createServer} from 'node:https';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createApp} from '../dist/app.js';
const folder=join(process.env.LOCALAPPDATA,'MatchVerseAdminTLS');
process.env.MV_OWNER_ID=readFileSync(join(folder,'owner'),'utf8').trim();
const ip=readFileSync(join(folder,'ip'),'utf8').trim();
const app=createApp();
const server=createServer({minVersion:'TLSv1.2',pfx:readFileSync(join(folder,'local.p12')),passphrase:readFileSync(join(folder,'pass'),'utf8').trim()},(req,res)=>{
 const url=req.url||'';
 if(url!=='/health'&&!url.startsWith('/api/v1/admin/')){res.writeHead(404);res.end();return}
 app(req,res)
});
server.listen(5443,ip,()=>console.log('Local MatchVerse HTTPS ready'));
