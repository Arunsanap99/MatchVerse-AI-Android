import './config/runtime.js'
import {login} from './services/ingestion/portal.js'
login(process.argv[2]).catch(()=>{console.error('Login unavailable. Check authorized origin and Chromium installation.');process.exitCode=1})