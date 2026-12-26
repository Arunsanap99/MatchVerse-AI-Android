import './config/runtime.js';
import {startMail} from './services/notifications/mail.js';import { env } from './config/env.js';
import { startWorker } from './services/ingestion/control.js';
import { startAlerts } from './services/notifications/pushSender.js';
import { startHireDoorDailyScheduler } from './services/ingestion/adapters/hiredoor.js';
if (!env.hasSupabaseAdmin) throw Error('Supabase service configuration required');
startWorker();
startHireDoorDailyScheduler();
startAlerts();
console.log('MatchVerse scan worker running');

startMail()
