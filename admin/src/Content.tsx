import { useEffect, useState } from 'react';
import { fetchJson } from './lib/api';
import './billing.css';
type Promo = {
  placements: string[];
  priority: number;
  duration: number;
  creative: string;
  image_path: string | null;
  preview?: string;
  impressions?: number;
  clicks?: number;
  unique_clicks?: number;
  title: string;
  body: string;
  cta: string;
  destination: string;
  starts_at: string;
  ends_at: string | null;
  enabled: boolean;
  id: string;
};
type Rows = {
  companies: { id: string; name: string; location: string; industry: string }[];
  promos: Promo[];
  history: { id: string; title: string; created_at: string }[];
};
const path = '/api/v1/admin/content/';
const local = (iso?: string | null) =>
  iso ? new Date(Date.parse(iso) - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
export function Content() {
  const [data, set] = useState<Rows>(),
    [page, move] = useState(0),
    [message, say] = useState(''),
    [busy, wait] = useState(false),
    [id, renew] = useState(() => crypto.randomUUID()),
    [draft, reset] = useState(() => crypto.randomUUID());
  async function load(p: number) {
    const r = await fetchJson<Rows>(path + '?page=' + p);
    set(r);
    move(p);
  }
  useEffect(() => {
    load(0).catch((e) => say(e.message));
  }, []);
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    wait(true);
    say('');
    try {
      await action();
      say('Saved');
      await load(page);
    } catch (e) {
      say((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const form = (b?: Promo) => (
    <form
      key={b?.id || draft}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const get = (key: string) => String(f.get(key) || '');
        void run(async () => {
          const file = f.get('image');
          let image_path = f.has('clearImage') ? null : (b?.image_path ?? null);
          if (file instanceof File && file.size) {
            if (file.size > 524288) throw Error('Image exceeds 512 KB');
            const data = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(Error('Cannot read image'));
              reader.readAsDataURL(file);
            });
            image_path = (
              await fetchJson<{ image_path: string }>(path + 'media', { method: 'POST', body: { data } })
            ).image_path;
          }
          await fetchJson(path + 'promotions/' + (b?.id || draft), {
            method: 'PUT',
            body: {
              image_path,
              placements: f.getAll('placement'),
              priority: Number(get('priority')),
              duration: Number(get('duration')),
              creative: get('creative'),
              title: get('title'),
              body: get('body'),
              cta: get('cta'),
              destination: get('url'),
              starts_at: new Date(get('start')).toISOString(),
              ends_at: get('end') ? new Date(get('end')).toISOString() : null,
              enabled: f.has('enabled'),
            },
          });
          if (!b) reset(crypto.randomUUID());
        });
      }}
    >
      <label>
        Title
        <input name="title" required maxLength={80} placeholder="Enter banner headline" defaultValue={b?.title} />
      </label>
      <label>
        Description
        <textarea name="body" required maxLength={350} placeholder="Enter short campaign description..." defaultValue={b?.body} />
      </label>
      <label>
        Button
        <input required name="cta" placeholder="e.g. Explore" defaultValue={b?.cta || 'Explore'} />
      </label>
      <label>
        Destination URL (HTTPS)
        <input required type="url" name="url" placeholder="https://example.com" defaultValue={b?.destination || ''} />
      </label>
      <label>
        Design
        <select name="creative" defaultValue={b?.creative || 'custom'}>
          <option value="custom">Custom app</option>
          <option value="skillverse">SkillVerse AI (https://skillverse.web.app only)</option>
        </select>
      </label>
      <label>
        Banner (PNG, JPEG or WebP up to 512 KB)
        <input name="image" type="file" accept="image/jpeg,image/png,image/webp" />
      </label>
      {b?.preview && (
        <label>
          <img alt="Current banner" style={{ maxWidth: 220, maxHeight: 100 }} src={b.preview} />
          <span>
            <input type="checkbox" name="clearImage" /> Remove image
          </span>
        </label>
      )}
      <fieldset>
        <legend>Show on at least one screen</legend>
        {['home', 'profile', 'interview', 'resume'].map((slot) => (
          <label key={slot}>
            <span>
              <input
                type="checkbox"
                name="placement"
                value={slot}
                defaultChecked={(b?.placements || ['home']).includes(slot)}
              />{' '}
              {slot}
            </span>
          </label>
        ))}
      </fieldset>
      <label>
        Priority (highest first)
        <input required type="number" min="0" max="999" name="priority" placeholder="e.g. 10" defaultValue={b?.priority ?? 0} />
      </label>
      <label>
        Seconds per slide
        <input required type="number" min="2" max="60" name="duration" placeholder="e.g. 5" defaultValue={b?.duration ?? 5} />
      </label>
      <label>
        Starts locally
        <input
          required
          type="datetime-local"
          name="start"
          defaultValue={local(b?.starts_at || new Date().toISOString())}
        />
      </label>
      <label>
        Ends locally
        <input type="datetime-local" name="end" defaultValue={local(b?.ends_at)} />
      </label>
      <label>
        <span>
          <input type="checkbox" name="enabled" defaultChecked={b?.enabled} /> Enabled
        </span>
      </label>
      <button className="btn btn-primary">{b ? 'Update banner' : 'Create banner'}</button>
      {b && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            if (window.confirm('Delete this campaign and its analytics?'))
              void run(() => fetchJson(path + 'promotions/' + b.id, { method: 'DELETE' }));
          }}
        >
          Delete campaign
        </button>
      )}
    </form>
  );
  return (
    <fieldset disabled={busy} className="mv-billing">
      <div role="status">{busy ? 'Working...' : message}</div>
      <section className="card">
        <h3>Promotions &amp; Campaigns</h3>
        <p>
          Unique clicks count installations. CTR uses clicks divided by impressions. Views are counted once
          per 30 seconds per installation.
        </p>
        <button className="btn" onClick={() => load(page).catch((e) => say(e.message))}>
          Refresh analytics
        </button>
        {data?.promos.map((b) => (
          <details key={JSON.stringify([b.id, b.enabled, b.title, b.image_path, b.starts_at, b.ends_at])}>
            <summary>
              {b.title} /{' '}
              {!b.enabled
                ? 'Disabled'
                : Date.parse(b.starts_at) > Date.now()
                  ? 'Scheduled'
                  : b.ends_at && Date.parse(b.ends_at) <= Date.now()
                    ? 'Ended'
                    : 'Live'}
              <div>
                {b.impressions || 0} impressions &middot; {b.unique_clicks || 0} unique clicks &middot;{' '}
                {b.clicks || 0} clicks &middot;{' '}
                {b.impressions ? (((b.clicks || 0) * 100) / b.impressions).toFixed(2) + '%' : '-'} CTR
              </div>
            </summary>
            {form(b)}
          </details>
        ))}
        <details>
          <summary>New banner</summary>
          {form()}
        </details>
      </section>
      <section className="card">
        <h3>Announcements</h3>
        <form
          key={id}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (!confirm('Send to all accounts with announcements enabled?')) return;
            void run(async () => {
              await fetchJson(path + 'announcements', {
                method: 'POST',
                body: { id, title: f.get('title'), body: f.get('body'), confirmed: true },
              });
              renew(crypto.randomUUID());
            });
          }}
        >
          <label>
            Subject
            <input name="title" required maxLength={90} placeholder="Enter announcement subject" />
          </label>
          <label>
            Message
            <textarea name="body" required maxLength={400} placeholder="Write the announcement message..." />
          </label>
          <button className="btn btn-primary">Review and send</button>
        </form>
        {data?.history.map((n) => (
          <p key={n.id}>
            {new Date(n.created_at).toLocaleString()} / {n.title}
          </p>
        ))}
      </section>
      <section className="card">
        <h3>Companies</h3>
        <button disabled={!page} onClick={() => void load(page - 1).catch((e) => say(e.message))}>
          Previous
        </button>{' '}
        {page + 1}{' '}
        <button
          disabled={data?.companies.length !== 30}
          onClick={() => void load(page + 1).catch((e) => say(e.message))}
        >
          Next
        </button>
        {data?.companies.map((c) => (
          <details key={c.id}>
            <summary>{c.name}</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(() =>
                  fetchJson(path + 'companies/' + c.id, {
                    method: 'PUT',
                    body: { location: f.get('location'), industry: f.get('industry') },
                  }),
                );
              }}
            >
              <label>
                Location
                <input name="location" placeholder="e.g. Bengaluru, India" defaultValue={c.location || ''} />
              </label>
              <label>
                Industry
                <input name="industry" placeholder="e.g. Software & AI" defaultValue={c.industry || ''} />
              </label>
              <button className="btn btn-primary">Save company</button>
            </form>
          </details>
        ))}
      </section>
    </fieldset>
  );
}
