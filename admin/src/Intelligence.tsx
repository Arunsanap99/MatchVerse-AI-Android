import { useEffect, useState } from 'react';
import { fetchJson } from './lib/api';
import './billing.css';

type Note = { id: string; topic: string; answer: string; enabled: boolean; category?: string; keywords?: string[] };
type MatchyConfig = {
  enabled: boolean;
  systemPrompt: string;
  supportEmail: string;
  knowledgeVersion: string;
  enabledTools: string[];
  aiProviderOrder: string;
};
type ToolMeta = { name: string; description: string; permission: string };
type Analytics = {
  total: number;
  avgLatencyMs: number;
  errors: number;
  escalated: number;
  byProvider: Record<string, number>;
  byTopic: Record<string, number>;
  byLanguage: Record<string, number>;
};
type ProviderInfo = { name: string; model: string; state: string; lastResult: string; retrySeconds: number };
type Rows = {
  notes: Note[];
  settings: { gap_threshold: number; semantic_tiebreak: boolean };
  votes: { topic: string; helpful: boolean }[];
  config?: MatchyConfig;
  knowledgeVersion?: string;
  coreKnowledgeCount?: number;
  tools?: ToolMeta[];
  analytics?: Analytics;
  providerStatus?: ProviderInfo[];
};

const url = '/api/v1/admin/intelligence/';

export function Intelligence() {
  const [rows, set] = useState<Rows>(),
    [status, say] = useState('Loading...'),
    [busy, lock] = useState(false),
    [evalPrompt, setEvalPrompt] = useState('How many jobs are available?'),
    [evalResult, setEvalResult] = useState<string>('');

  async function load() {
    set(await fetchJson<Rows>(url));
    say('');
  }
  useEffect(() => {
    load().catch((e) => say(e.message));
  }, []);

  async function save(route: string, body: unknown, method = 'PUT') {
    if (busy) return;
    lock(true);
    try {
      const res = await fetchJson<Record<string, unknown>>(url + route, { method, body });
      await load();
      say(route === 'sync-knowledge' ? `Synced ${res.synced}/${res.total} KB entries (v${res.version})` : 'Saved');
    } catch (e) {
      say((e as Error).message);
    } finally {
      lock(false);
    }
  }

  async function runEval() {
    if (busy || !evalPrompt.trim()) return;
    lock(true);
    try {
      const res = await fetchJson<{ reply: string; provider: string; topic: string; toolNames: string[]; latencyMs: number }>(
        url + 'evaluate',
        { method: 'POST', body: { text: evalPrompt, useCloud: false } },
      );
      setEvalResult(`[${res.provider} · ${res.topic} · ${res.latencyMs}ms · tools: ${res.toolNames.join(', ') || 'none'}]\n${res.reply}`);
    } catch (e) {
      setEvalResult((e as Error).message);
    } finally {
      lock(false);
    }
  }

  const form = (note?: Note) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        void save('notes', {
          id: note?.id || crypto.randomUUID(),
          topic: f.get('topic'),
          answer: f.get('answer'),
          enabled: f.has('enabled'),
        });
      }}
    >
      <label>
        Topic
        <input name="topic" required minLength={2} maxLength={90} placeholder="e.g. Resume formatting tips" defaultValue={note?.topic} />
      </label>
      <label>
        Verified guidance
        <textarea name="answer" rows={4} required minLength={5} maxLength={700} placeholder="Write verified career guidance for Matchy AI..." defaultValue={note?.answer} />
      </label>
      <label>
        <input type="checkbox" name="enabled" defaultChecked={note?.enabled} /> Published to Matchy
      </label>
      <button className="btn btn-primary">Save article</button>
    </form>
  );

  return (
    <fieldset disabled={busy} className="mv-billing">
      <div role="status">{busy ? 'Working...' : status}</div>
      {rows && (
        <>
          <section className="card">
            <h3>Matching settings</h3>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void save('settings', {
                  gap_threshold: Number(f.get('threshold')),
                  semantic_tiebreak: f.has('tie'),
                });
              }}
            >
              <label>
                Show skill gap guidance below this score
                <input
                  name="threshold"
                  type="number"
                  required
                  min={10}
                  max={95}
                  placeholder="e.g. 65"
                  defaultValue={rows.settings.gap_threshold}
                />
              </label>
              <label>
                <input name="tie" type="checkbox" defaultChecked={rows.settings.semantic_tiebreak} /> Use
                related fields for search and tied scores
              </label>
              <button className="btn btn-primary">Save settings</button>
            </form>
          </section>

          {rows.config && (
            <section className="card">
              <h3>Matchy AI Controls &amp; Configuration</h3>
              <p>
                Knowledge version: <b>{rows.knowledgeVersion}</b> ({rows.coreKnowledgeCount ?? 0} core entries)
              </p>
              {!!rows.providerStatus?.length && (
                <p>
                  Providers:{' '}
                  {rows.providerStatus.map((p) => `${p.name} (${p.model}: ${p.state})`).join(' · ')}
                </p>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const enabledTools = (rows.tools ?? [])
                    .map((t) => t.name)
                    .filter((name) => f.has('tool:' + name));
                  void save('config', {
                    enabled: f.has('enabled'),
                    supportEmail: String(f.get('supportEmail') || ''),
                    aiProviderOrder: String(f.get('aiProviderOrder') || 'gemini,groq'),
                    systemPrompt: String(f.get('systemPrompt') || ''),
                    enabledTools,
                  });
                }}
              >
                <label>
                  <input type="checkbox" name="enabled" defaultChecked={rows.config.enabled} /> Enable Matchy AI (uncheck for emergency disable)
                </label>
                <label>
                  Official support email
                  <input name="supportEmail" type="email" required defaultValue={rows.config.supportEmail} />
                </label>
                <label>
                  AI provider order
                  <input name="aiProviderOrder" defaultValue={rows.config.aiProviderOrder} />
                </label>
                <label>
                  Additional system prompt instructions
                  <textarea name="systemPrompt" rows={3} maxLength={1500} defaultValue={rows.config.systemPrompt} placeholder="Optional reviewed guidance appended to Matchy system prompt" />
                </label>
                <details>
                  <summary>Tool permissions ({rows.config.enabledTools.length}/{rows.tools?.length ?? 0} enabled)</summary>
                  {(rows.tools ?? []).map((t) => (
                    <label key={t.name} style={{ display: 'block', marginBlock: 4 }}>
                      <input
                        type="checkbox"
                        name={'tool:' + t.name}
                        defaultChecked={rows.config!.enabledTools.includes(t.name)}
                      />{' '}
                      <code>{t.name}</code> ({t.permission}) — {t.description}
                    </label>
                  ))}
                </details>
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <button className="btn btn-primary">Save AI config</button>
                  <button type="button" onClick={() => void save('sync-knowledge', {}, 'POST')}>
                    Sync core knowledge base
                  </button>
                </div>
              </form>
            </section>
          )}

          {rows.analytics && (
            <section className="card">
              <h3>Matchy Analytics (privacy-safe)</h3>
              <p>
                Requests: <b>{rows.analytics.total}</b> · Avg latency: <b>{rows.analytics.avgLatencyMs}ms</b> ·
                Fallbacks/errors: <b>{rows.analytics.errors}</b> · Escalations: <b>{rows.analytics.escalated}</b>
              </p>
              <p>
                By language:{' '}
                {Object.entries(rows.analytics.byLanguage)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(' · ') || 'No requests yet'}
              </p>
              <p>
                By provider:{' '}
                {Object.entries(rows.analytics.byProvider)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(' · ') || 'No requests yet'}
              </p>
            </section>
          )}

          <section className="card">
            <h3>Evaluation runner</h3>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={evalPrompt}
                onChange={(e) => setEvalPrompt(e.target.value)}
                placeholder="Test question for Matchy..."
                style={{ flex: 1 }}
              />
              <button type="button" className="btn btn-primary" onClick={() => void runEval()}>
                Run test
              </button>
            </div>
            {evalResult && (
              <pre style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>{evalResult}</pre>
            )}
          </section>

          <section className="card">
            <h3>Matchy knowledge</h3>
            <p>
              Review recent voluntary feedback before updating guidance. No private chat text is collected
              here.
            </p>
            {[...new Set(rows.votes.map((v) => v.topic))].map((t) => (
              <p key={t}>
                {t} · {rows.votes.filter((v) => v.topic === t && v.helpful).length} helpful /{' '}
                {rows.votes.filter((v) => v.topic === t).length} ratings
              </p>
            ))}
            {rows.notes.map((n) => (
              <details key={n.id}>
                <summary>
                  {n.topic} · {n.enabled ? 'Published' : 'Draft'}
                </summary>
                {form(n)}
              </details>
            ))}
            <details key={rows.notes.length}>
              <summary>New article</summary>
              {form()}
            </details>
          </section>
        </>
      )}
    </fieldset>
  );
}
