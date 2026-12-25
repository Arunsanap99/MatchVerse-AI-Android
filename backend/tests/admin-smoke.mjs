import {chromium} from 'playwright'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const server=createServer(async(req,res)=>{
 const file=req.url==='/'?'index.html':req.url.slice(1)
 if(!/^(index\.html|assets\/[a-zA-Z0-9_-]+\.(css|js))$/.test(file)){res.writeHead(404).end();return}
 const data=await readFile(new URL('../../admin/dist/'+file,import.meta.url))
 res.setHeader('Content-Type',file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html')
 res.end(data)
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
let browser
try{
browser=await chromium.launch({headless:true})
const page=await browser.newPage()
const errors=[]
page.on('pageerror',e=>errors.push(e.name))
await page.goto('http://127.0.0.1:'+server.address().port)
await page.locator('input[type=email]').waitFor({timeout:10000})
assert.equal(await page.locator('input[type=password]').count(),1)
assert.equal(await page.locator('table').count(),0)
assert.equal(errors.length,0)
console.log('PASS anonymous admin login page, protected tables absent')
}finally{await browser?.close();server.close()}
