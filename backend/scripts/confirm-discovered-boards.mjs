import { readFile, writeFile } from 'node:fs/promises';

// The discovery inventory contains possible tenants. Only provider-owned identity
// metadata can promote one into the source registry.
const inventory = JSON.parse(await readFile(new URL('./discovered-boards.json', import.meta.url), 'utf8'));
const target = new URL('../src/services/ingestion/confirmedBoards.json', import.meta.url);
const known = JSON.parse(await readFile(target, 'utf8'));
const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
for (const candidate of inventory) {
  const {type, slug, name} = candidate;
  if (!['greenhouse','smartrecruiters'].includes(type) || !/^[a-z0-9_-]+$/i.test(slug)) continue;
  if (known.some(b => b.type === type && b.slug === slug)) continue;
  const endpoint = type === 'greenhouse'
    ? 'https://boards-api.greenhouse.io/v1/boards/' + encodeURIComponent(slug)
    : 'https://api.smartrecruiters.com/v1/companies/' + encodeURIComponent(slug) + '/postings?limit=1';
  try {
    const res = await fetch(endpoint, {signal:AbortSignal.timeout(5000), redirect:'error'});
    if (res.status === 429) break;
    if (!res.ok) continue;
    const data = await res.json();
    const identity = type === 'greenhouse' ? data.name : data.content?.[0]?.company?.name;
    if (!identity || normalize(identity) !== normalize(name)) continue;
    known.push({type, slug, name, evidence: endpoint});
  } catch { continue; }
  finally { await new Promise(resolve => setTimeout(resolve, 250)); }
}
await writeFile(target, JSON.stringify(known, null, 2) + '\n');
console.log('Confirmed employer boards:', known.length);
