import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { MASTER_SOURCE_CATALOG } from './sourceCatalog.js';
function key() {
  const k = Buffer.from(process.env.MV_CREDENTIAL_KEY || '', 'base64');
  if (k.length !== 32) throw Error('Server credential vault is unavailable');
  return k;
}
export function seal(id: string, values: Record<string, string>) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), nonce);
  cipher.setAAD(Buffer.from(id));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64');
}
export function unseal(id: string, ciphertext: string) {
  const bytes = Buffer.from(ciphertext, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'),
  ) as Record<string, string>;
}
export async function storeKeys(id: string, values: Record<string, string>) {
  const names = MASTER_SOURCE_CATALOG.find((s) => s.id === id)?.envKeys;
  if (
    !names?.length ||
    !names.every((n) => values[n]?.trim()) ||
    names.some((n) => n.endsWith('_EMAIL') && !/^[^\s@\\]+@[^\s@\\]+\.[^\s@\\]+$/.test(values[n])) ||
    names.some((n) => /[\r\n]/.test(values[n])) ||
    Object.keys(values).some((n) => !names.includes(n))
  )
    throw Error('Invalid credential fields');
  const r = await getSupabaseAdminClient()!
    .from('source_credentials')
    .upsert({ source_id: id, ciphertext: seal(id, values), updated_at: new Date().toISOString() });
  if (r.error) throw Error('Credential storage unavailable');
}
export async function keys(id: string) {
  const r = await getSupabaseAdminClient()!
    .from('source_credentials')
    .select('ciphertext')
    .eq('source_id', id)
    .maybeSingle();
  if (r.error) throw Error('Credential lookup unavailable');
  const names = MASTER_SOURCE_CATALOG.find((s) => s.id === id)?.envKeys || [];
  const source = r.data ? unseal(id, r.data.ciphertext) : process.env;
  return Object.fromEntries(names.filter((n) => source[n]?.trim()).map((n) => [n, source[n]]));
}
