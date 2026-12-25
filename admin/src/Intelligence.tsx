import { useEffect, useState } from 'react';
import { fetchJson } from './lib/api';
import './billing.css';
type Note = { id: string; topic: string; answer: string; enabled: boolean };
type Rows = {
  notes: Note[];
  settings: { gap_threshold: number; semantic_tiebreak: boolean };
  votes: { topic: string; helpful: boolean }[];
};
const url = '/api/v1/admin/intelligence/';
export function Intelligence() {
  const [rows, set] = useState<Rows>(),
    [status, say] = useState('Loading...'),
    [busy, lock] = useState(false);
  async function load() {
    set(await fetchJson<Rows>(url));
    say('');
  }
  useEffect(() => {
    load().catch((e) => say(e.message));
  }, []);
  async function save(route: string, body: unknown) {
    if (busy) return;
    lock(true);
    try {
      await fetchJson(url + route, { method: 'PUT', body });
      await load();
      say('Saved');
    } catch (e) {
      say((e as Error).message);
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
      <div role="status">{busy ? 'Saving...' : status}</div>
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
