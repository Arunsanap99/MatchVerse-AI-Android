import './runtime.js';
import { z } from 'zod';

const cleanEnv = (v: string) => v.trim().replace(/^["']+|["']+$/g, '').trim();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:8081'),
  SUPABASE_URL: z.preprocess((v) => (typeof v === 'string' ? cleanEnv(v) : v), z.string().url().optional().or(z.literal(''))),
  SUPABASE_PUBLISHABLE_KEY: z.string().transform(cleanEnv).optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().transform(cleanEnv).optional().default(''),
  ENABLE_SCHEDULER: z.enum(['true', 'false']).default('false'),
  SCAN_INTERVAL_MINUTES: z.coerce.number().int().min(15).max(1440).default(180),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid backend environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export function allowedOrigins(raw: string, mode: string) {
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter((v) => {
      try {
        const u = new URL(v);
        return (
          v === u.origin && (u.protocol === 'https:' || (mode !== 'production' && u.protocol === 'http:'))
        );
      } catch {
        return false;
      }
    });
}
export const env = {
  ...parsed.data,
  corsOrigins: allowedOrigins(parsed.data.CORS_ORIGINS, parsed.data.NODE_ENV),
  hasSupabasePublic: Boolean(parsed.data.SUPABASE_URL && parsed.data.SUPABASE_PUBLISHABLE_KEY),
  hasSupabaseAdmin: Boolean(parsed.data.SUPABASE_URL && parsed.data.SUPABASE_SERVICE_ROLE_KEY),
};
