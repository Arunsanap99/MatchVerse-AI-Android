import { createHash } from 'node:crypto';
import nodemailer from 'nodemailer';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
const headings = {
  ticket: 'Support request received',
  reply: 'New support reply',
  job_match: 'New job match',
  interview: 'Upcoming interview',
};
export type Kind = keyof typeof headings;
const escape = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export function template(kind: Kind, body: string) {
  const subject = headings[kind];
  return {
    subject: 'MatchVerse | ' + subject,
    text: subject + '\n\n' + body + '\n\nOpen MatchVerse to view details or manage email preferences.',
    html:
      '<div style="max-width:560px;margin:auto;font:16px Arial;color:#0f172a;border:1px solid #e2e8f0;border-radius:14px;padding:24px"><strong style="color:#2563eb;font-size:22px">Match<span style="color:#0f766e">Verse</span></strong><h2>' +
      subject +
      '</h2><p style="line-height:1.6">' +
      escape(body).replaceAll('\n', '<br>') +
      '</p><p style="color:#475569;font-size:13px">Open MatchVerse to view details or manage email preferences.</p></div>',
  };
}
let verifiedUntil = 0;
let lastFailure = '';
let verifiedConfig = '';
function configId() {
  const { SMTP_USER, SMTP_PASS, SMTP_HOST, SMTP_PORT, SMTP_FROM, SMTP_SECURE } = process.env;
  return createHash('sha256')
    .update(JSON.stringify([SMTP_USER, SMTP_PASS, SMTP_HOST, SMTP_PORT, SMTP_FROM, SMTP_SECURE]))
    .digest('hex');
}
function transport() {
  const {
    SMTP_USER: user,
    SMTP_PASS: pass,
    SMTP_HOST: host = 'smtp.gmail.com',
    SMTP_PORT: port = '587',
  } = process.env;
  if (!user || !pass || !host || !['465', '587'].includes(port)) return null;
  const secure = port === '465';
  if (process.env.SMTP_SECURE !== undefined && process.env.SMTP_SECURE !== String(secure)) return null;
  return nodemailer.createTransport({
    host,
    port: Number(port),
    secure,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    requireTLS: true,
    auth: { user, pass: host === 'smtp.gmail.com' ? pass.replace(/\s/g, '') : pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}
export function mailStatus() {
  const verified = Date.now() < verifiedUntil && verifiedConfig === configId();
  return {
    state: !verified
      ? 'unconfigured'
      : process.env.SMTP_ENABLED === 'true' && process.env.ENABLE_EMAIL_WORKER === 'true'
        ? 'enabled'
        : 'verified, delivery off',
    reason: verified
      ? null
      : !process.env.SMTP_PASS?.trim()
        ? 'SMTP password missing'
        : !process.env.SMTP_USER?.trim()
          ? 'SMTP username missing'
          : lastFailure || 'Verify host, port and credentials',
    verified,
  };
}
export async function verifyMail() {
  const fingerprint = configId();
  verifiedUntil = 0;
  lastFailure = '';
  const client = transport();
  if (!client) return mailStatus();
  try {
    if (await client.verify()) {
      verifiedConfig = fingerprint;
      verifiedUntil = Date.now() + 900000;
    }
  } catch (err) {
    const code = (err as { code?: string })?.code;
    lastFailure =
      code === 'EAUTH'
        ? 'SMTP authentication rejected'
        : code === 'ETIMEDOUT'
          ? 'SMTP timeout'
          : code === 'ESOCKET'
            ? 'SMTP TLS or socket failure'
            : 'SMTP connection failed';
    verifiedUntil = 0;
  } finally {
    client.close();
  }
  return mailStatus();
}
export async function drainMail() {
  if (process.env.SMTP_ENABLED !== 'true' || process.env.ENABLE_EMAIL_WORKER !== 'true') return;
  if (!mailStatus().verified && !(await verifyMail()).verified) return;
  const client = transport(),
    db = getSupabaseAdminClient();
  if (!client || !db) return;
  // A crashed sender may have already handed the message to SMTP.
  const stale = await db
    .from('email_queue')
    .update({
      status: 'review',
      last_error: 'Interrupted delivery, verify before retry',
      updated_at: new Date().toISOString(),
    })
    .eq('status', 'sending')
    .lt('updated_at', new Date(Date.now() - 30 * 60000).toISOString());
  if (stale.error) throw stale.error;
  const due = await db
    .from('email_queue')
    .select('*')
    .in('status', ['pending', 'retry'])
    .lte('next_try', new Date().toISOString())
    .order('next_try')
    .limit(12);
  if (due.error) throw due.error;
  try {
    for (const m of due.data) {
      const attempt = m.attempts + 1;
      const claim = await db
        .from('email_queue')
        .update({ status: 'sending', attempts: attempt, updated_at: new Date().toISOString() })
        .eq('id', m.id)
        .eq('attempts', m.attempts)
        .eq('status', m.status)
        .select('id')
        .maybeSingle();
      if (!claim.data) continue;
      const finish = async (status: string, reason: string | null = null) => {
        const r = await db
          .from('email_queue')
          .update({
            status,
            last_error: reason,
            updated_at: new Date().toISOString(),
            next_try: new Date(Date.now() + 60000 * 2 ** attempt).toISOString(),
          })
          .eq('id', m.id)
          .eq('status', 'sending');
        if (r.error) throw r.error;
      };
      const prefs = await db
        .from('candidate_preferences')
        .select('email_support,email_jobs,email_interviews,job_alerts_enabled,interview_reminders_enabled')
        .eq('user_id', m.user_id)
        .maybeSingle();
      const recipient = await db.auth.admin.getUserById(m.user_id);
      if (prefs.error || recipient.error) {
        await finish(attempt < 5 ? 'retry' : 'failed', 'Account lookup failed');
        continue;
      }
      const p = prefs.data;
      const allowed =
        m.kind === 'job_match'
          ? p?.email_jobs && p.job_alerts_enabled
          : m.kind === 'interview'
            ? p?.email_interviews && p.interview_reminders_enabled
            : p?.email_support;
      if (
        !allowed ||
        !recipient.data.user?.email_confirmed_at ||
        !recipient.data.user.email ||
        Date.parse(m.created_at) < Date.now() - 86400000
      ) {
        await finish('skipped');
        continue;
      }
      const from = process.env.SMTP_FROM || process.env.SMTP_USER!;
      try {
        const receipt = await client.sendMail({
          from: { name: process.env.SMTP_FROM_NAME || 'MatchVerse AI Support', address: from },
          replyTo: process.env.SUPPORT_EMAIL || 'matchverseai.support@gmail.com',
          to: recipient.data.user.email,
          messageId: '<' + m.id + '@' + from.split('@').pop() + '>',
          ...template(m.kind, m.body),
        });
        if (!receipt.accepted.length) {
          await finish('failed', 'Recipient rejected');
          continue;
        }
      } catch (err) {
        const e = err as { responseCode?: number; code?: string; command?: string };
        const transient =
          (e.responseCode && e.responseCode >= 400 && e.responseCode < 500) ||
          e.command === 'CONN' ||
          e.code === 'EDNS';
        await finish(
          transient && attempt < 5 ? 'retry' : e.responseCode ? 'failed' : 'review',
          'SMTP ' + (e.responseCode || 'delivery unconfirmed'),
        );
        continue;
      }
      await finish('sent');
    }
  } finally {
    client.close();
  }
}
export function startMail() {
  if (process.env.ENABLE_EMAIL_WORKER !== 'true' || process.env.SMTP_ENABLED !== 'true') return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await drainMail();
    } catch {
      console.error('Mail queue unavailable');
    } finally {
      running = false;
    }
  };
  setInterval(tick, 60000).unref();
  void tick();
}
