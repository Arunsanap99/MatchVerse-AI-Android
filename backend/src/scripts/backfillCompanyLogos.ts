import '../config/runtime.js';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { buildDomainLogoUrl, extractEmployerDomainFromUrl } from '../services/ingestion/companyLogos.js';
import { isValidCompanyLogoUrl } from '../services/ingestion/validator.js';

function parseLimitArg(fallback = 500): number {
  const arg = process.argv.find((a) => a.startsWith('--limit='))?.slice('--limit='.length);
  const parsed = Number.parseInt(arg || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 5000) : fallback;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const limit = parseLimitArg(1000);
  const t0 = Date.now();
  const admin = getSupabaseAdminClient();
  if (!admin) {
    throw new Error('Supabase admin client is not configured');
  }

  let scanned = 0;
  let updated = 0;
  let skippedNoDomain = 0;
  let failed = 0;
  const samples: Array<{ name: string; domain: string; logoUrl: string; from: string }> = [];

  const pageSize = 200;
  let lastId: string | null = null;

  while (scanned < limit) {
    const batchSize = Math.min(pageSize, limit - scanned);
    let query = admin
      .from('companies')
      .select('id, name, logo_url, website, careers_url')
      .is('logo_url', null)
      .order('id', { ascending: true })
      .limit(batchSize);
    if (lastId) query = query.gt('id', lastId);
    const { data: companies, error } = await query;

    if (error) {
      console.error(`Failed loading companies after id ${lastId ?? 'start'}:`, error.message);
      process.exitCode = 1;
      break;
    }
    if (!companies || companies.length === 0) break;
    lastId = String(companies[companies.length - 1].id);

    const missingIds: string[] = [];
    const resolved = new Map<string, { name: string; domain: string; logoUrl: string; from: string }>();

    for (const c of companies) {
      scanned++;
      const websiteDomain = extractEmployerDomainFromUrl(c.website);
      const careersDomain = websiteDomain ? null : extractEmployerDomainFromUrl(c.careers_url);
      const domain = websiteDomain ?? careersDomain;
      if (domain) {
        const logoUrl = buildDomainLogoUrl(domain);
        if (isValidCompanyLogoUrl(logoUrl)) {
          resolved.set(String(c.id), {
            name: String(c.name),
            domain,
            logoUrl,
            from: websiteDomain ? 'website' : 'careers_url',
          });
          continue;
        }
      }
      missingIds.push(String(c.id));
    }

    // For companies without website/careers_url domain, infer verified domain from a published job apply_url
    if (missingIds.length > 0) {
      const { data: jobRows } = await admin
        .from('jobs')
        .select('company_id, company_name, apply_url')
        .in('company_id', missingIds)
        .eq('status', 'published')
        .limit(missingIds.length * 3);

      const seenJobDomain = new Set<string>();
      for (const j of jobRows ?? []) {
        const cid = j.company_id ? String(j.company_id) : '';
        if (!cid || seenJobDomain.has(cid)) continue;
        const domain = extractEmployerDomainFromUrl(j.apply_url);
        if (!domain) continue;
        const logoUrl = buildDomainLogoUrl(domain);
        if (!isValidCompanyLogoUrl(logoUrl)) continue;
        seenJobDomain.add(cid);
        resolved.set(cid, {
          name: String(j.company_name || ''),
          domain,
          logoUrl,
          from: 'job_apply_url',
        });
      }
    }

    skippedNoDomain += companies.length - resolved.size;

    const entries = Array.from(resolved.entries());
    for (let i = 0; i < entries.length; i += 10) {
      const chunk = entries.slice(i, i + 10);
      await Promise.all(
        chunk.map(async ([id, info]) => {
          if (samples.length < 15) {
            samples.push({ name: info.name, domain: info.domain, logoUrl: info.logoUrl, from: info.from });
          }
          if (dryRun) {
            updated++;
            return;
          }
          const { error: upErr } = await admin
            .from('companies')
            .update({ logo_url: info.logoUrl })
            .eq('id', id)
            .is('logo_url', null);
          if (upErr) {
            failed++;
          } else {
            updated++;
          }
        }),
      );
    }

    if (companies.length < batchSize) break;
  }

  console.log(
    JSON.stringify(
      {
        dryRun,
        elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
        scanned,
        updated,
        skippedNoDomain,
        failed,
        samples,
      },
      null,
      2,
    ),
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
