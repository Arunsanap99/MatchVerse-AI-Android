const fs=require('node:fs')
const path=require('node:path')
const engine=fs.readFileSync(path.join(__dirname,'../../backend/src/services/matching/matchingEngine.ts'),'utf8')
fs.writeFileSync(path.join(__dirname,'../src/lib/matchingEngine.ts'),'// Generated from backend by scripts/sync-engine.cjs\n'+engine)

fs.writeFileSync(path.join(__dirname,'../src/lib/concepts.ts'),fs.readFileSync(path.join(__dirname,'../../backend/src/services/matching/concepts.ts'),'utf8').replace('./matchingEngine.js','./matchingEngine'))
