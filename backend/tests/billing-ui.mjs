// Isolated browser component test. No network or hosted writes.
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('../../admin/', import.meta.url));
const { build } = createRequire(root + 'package.json')('esbuild');
const bundle = await build({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client';import {Billing} from './src/Billing';createRoot(document.getElementById('root')).render(<Billing/>);`,
    loader: 'tsx',
    resolveDir: root,
  },
  bundle: true,
  jsx: 'automatic',
  write: false,
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'fixture',
      setup(b) {
        b.onResolve({ filter: /lib\/api$/ }, () => ({ path: 'api', namespace: 'test' }));
        b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
          contents: `
 const d={items:[],settings:{monetization_enabled:false,revision:0},plans:[],revenue:{gross:0,net:0,refunds:0,last30:0},subscriptions:[],audit:[],total:0,subscriptionCount:0};
 export const adminApi={getUsers:async()=>({items:[]})};
 export async function fetchJson(url,o){
 if(o?.method==='PUT')d.settings=o.body;
 if(o?.method==='POST')d.items.push({...o.body,id:'one',revision:1});
 if(o?.method==='PATCH')d.items[0]={...o.body.item,id:'one',revision:2};
 d.total=d.items.length;
 return structuredClone(d);
 }`,
        }));
      },
    },
  ],
});
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
  await page.goto('http://localhost/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  await page.getByLabel(/Monetization flag/).check();
  await page.getByText(/Preference saved/).waitFor();
  await page.getByText('Free for everyone').waitFor();
  await click('Coupon');
  await page.locator('[name=name]').fill('Summer');
  await page.locator('[name=discount]').fill('20');
  await click('Generate code');
  assert.match(await page.locator('[name=code]').inputValue(), /^MV-[0-9A-F]{16}$/);
  await page.locator('[name=start]').fill('2099-01-01T10:00:00');
  await page.locator('[name=enabled]').check();
  await click('Save coupon');
  await page.getByText(/Scheduled/).waitFor();
  await click('Edit');
  await page.locator('[name=discount]').fill('35');
  await click('Save coupon');
  await page.getByText(/35%/).waitFor();
  await click('Disable');
  await page
    .locator('.bill-row')
    .getByText(/Disabled/)
    .waitFor();
  for (const name of ['Plan', 'Discount campaign', 'Free trial', 'Premium access']) await click(name);
  console.log('PASS isolated billing UI flag, coupon generation, scheduling, editing, disabling, tabs');
} finally {
  await browser.close();
}
