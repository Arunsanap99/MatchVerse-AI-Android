import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createApp} from '../dist/app.js';
import {startWorker} from '../dist/services/ingestion/control.js';
const owner=join(process.env.LOCALAPPDATA||'.','MatchVerseAdminTLS','owner');
if(existsSync(owner))process.env.MV_OWNER_ID=readFileSync(owner,'utf8').trim();
if(process.env.MV_LOCAL_SCAN_WORKER==='true')startWorker();
createApp().listen(5000,'127.0.0.1',()=>console.log('Local API on 127.0.0.1:5000, loopback only'));
