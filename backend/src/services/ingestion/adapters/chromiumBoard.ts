import type { Browser } from 'playwright';

// This transport is only used for approved Greenhouse board IDs on Windows and Render.
let instance: Promise<Browser> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let active = 0;
export async function readGreenhouse(url: string): Promise<{ jobs: Record<string, unknown>[] }> {
  const target = new URL(url);
  if (target.origin !== 'https://boards-api.greenhouse.io' || target.username || target.password ||
      !/^\/v1\/boards\/[\w-]+\/jobs$/.test(target.pathname) || target.search !== '?content=true')
    throw Error('Unrecognized board endpoint');
  clearTimeout(idle);
  active++;
  try {
    if(process.env.RENDER==='true'&&!process.env.PLAYWRIGHT_BROWSERS_PATH)process.env.PLAYWRIGHT_BROWSERS_PATH='0';
    instance ??= import('playwright').then(({chromium}) => chromium.launch({headless:true,args:['--disable-background-networking','--disable-extensions','--disable-dev-shm-usage']}))
      .catch(error => { instance = undefined; throw error; });
    const browser = await instance;
    const page = await browser.newPage({userAgent:'MatchVerse-Bot/0.1', javaScriptEnabled:false, serviceWorkers:'block'});
    try {
      await page.route('**/*', route => route.request().url() === url && route.request().method() === 'GET'
        ? route.continue() : route.abort());
      const response = await page.goto(url, {timeout:45000,waitUntil:'domcontentloaded'});
      if (!response || response.url() !== url || !response.ok()) throw Error('Board unavailable');
      if (!response.headers()['content-type']?.includes('application/json')) throw Error('Expected JSON board response');
      // Chromium can evict large bodies from its inspector cache. Read the
      // already loaded JSON document without issuing a second request.
      const data = await response.json().catch(async (error: unknown) => {
        if (!(error instanceof Error) || !/evicted from inspector cache/i.test(error.message)) throw error;
        const text = await page.locator('pre').first().textContent({timeout:5000});
        return JSON.parse(text || '');
      });
      if (!Array.isArray(data?.jobs)) throw Error('Invalid board response');
      return data;
    } finally { await page.close(); }
  } finally {
    active--;
    if (!active) idle = setTimeout(() => {
      const previous = instance;
      instance = undefined;
      void previous?.then(browser => browser.close()).catch(() => {});
    }, 15000);
  }
}

export async function closeBoardBrowser(){
  if(active)return;
  clearTimeout(idle);
  const previous=instance;
  instance=undefined;
  await previous?.then(browser=>browser.close()).catch(()=>{});
}
