import './billing.css';
import { useState, useEffect } from 'react';
import { fetchJson, adminApi, type ProfileRow } from './lib/api';
const labels = {
  plan: 'Plan',
  coupon: 'Coupon',
  campaign: 'Discount campaign',
  trial: 'Free trial',
  grant: 'Premium access',
};
type Kind = keyof typeof labels;
type Item = {
  id: string;
  revision: number;
  kind: Kind;
  name: string;
  enabled: boolean;
  starts_at: string;
  ends_at: string | null;
  code: string;
  discount_percent: number;
  trial_days: number;
  amount_minor: number;
  cadence: string;
  plan_id: string | null;
  user_id: string;
};
type Data = {
  settings: { revision: number; monetization_enabled: boolean };
  items: Item[];
  plans: { id: string; name: string }[];
  total: number;
  subscriptionCount: number;
  subscriptions: { user_id: string; provider: string; status: string; ends_at: string }[];
  audit: { actor: string; target: string; action: string; created_at: string }[];
  revenue: Record<string, number>;
};
const base = '/api/v1/admin/billing';
const money = (n: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(n / 100);
function local(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}
function state(row: Item, now: number) {
  return !row.enabled
    ? 'Disabled'
    : Date.parse(row.starts_at) > now
      ? 'Scheduled'
      : row.ends_at && Date.parse(row.ends_at) <= now
        ? 'Expired'
        : 'In window';
}
function fields(row: Item) {
  const common = {
    name: row.name,
    kind: row.kind,
    enabled: row.enabled,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
  };
  switch (row.kind) {
    case 'plan':
      return { ...common, cadence: row.cadence, amount_minor: row.amount_minor };
    case 'grant':
      return { ...common, user_id: row.user_id };
    case 'trial':
      return { ...common, trial_days: row.trial_days, plan_id: row.plan_id };
    default:
      return {
        ...common,
        plan_id: row.plan_id,
        discount_percent: row.discount_percent,
        ...(row.kind === 'coupon' ? { code: row.code } : {}),
      };
  }
}
function Account({ value }: { value?: string }) {
  const [page, setPage] = useState(0),
    [users, setUsers] = useState<ProfileRow[]>([]),
    [error, fail] = useState('');
  const [id, setId] = useState(value || '');
  useEffect(() => {
    let active = true;
    fail('');
    adminApi
      .getUsers(page * 100)
      .then((r) => {
        if (active) setUsers(r.items);
      })
      .catch(() => {
        if (active) fail('Account lookup unavailable. Enter the user ID.');
      });
    return () => {
      active = false;
    };
  }, [page]);
  return (
    <div className="field">
      <label>Account email or user ID</label>
      <input
        required
        name="user_id"
        list="billing-users"
        value={id}
        onChange={(e) => setId(e.target.value)}
        placeholder="Select account or paste UUID"
      />
      <datalist id="billing-users">
        {users.map((u) => (
          <option key={u.id} value={u.id}>
            {u.email || u.full_name}
          </option>
        ))}
      </datalist>
      <div>
        {error}
        <button className="btn btn-ghost" type="button" disabled={!page} onClick={() => setPage(page - 1)}>
          Previous accounts
        </button>
        <button
          className="btn btn-ghost"
          type="button"
          disabled={users.length < 100}
          onClick={() => setPage(page + 1)}
        >
          More accounts
        </button>
      </div>
    </div>
  );
}
export function Billing() {
  const [data, setData] = useState<Data>(),
    [busy, lock] = useState(false),
    [message, say] = useState(''),
    [page, setPage] = useState(0);
  const [kind, choose] = useState<Kind>('plan'),
    [edit, select] = useState<Item>(),
    [version, reset] = useState(0),
    [now, time] = useState(Date.now);
  async function load(p = page) {
    const result = await fetchJson<Data>(base + '?page=' + p);
    setData(result);
    setPage(p);
  }
  useEffect(() => {
    load().catch((e) => say(e.message));
    const timer = setInterval(() => time(Date.now()), 15000);
    return () => clearInterval(timer);
  }, []);
  function start(k: Kind, r?: Item) {
    choose(k);
    select(r);
    reset((v) => v + 1);
    say('');
  }
  async function run(task: () => Promise<unknown>, done = '') {
    lock(true);
    say('');
    try {
      await task();
      if (done) {
        start(kind);
        say(done);
        try {
          await load();
        } catch {
          say('Saved. Refresh to see the latest data.');
        }
      }
    } catch (e) {
      say((e as Error).message);
    } finally {
      lock(false);
    }
  }
  const save = (r: Item) =>
    fetchJson(base + '/items' + (r.id ? '/' + r.id : ''), {
      method: r.id ? 'PATCH' : 'POST',
      body: r.id ? { revision: r.revision, item: fields(r) } : fields(r),
    });
  const requested = data?.settings.monetization_enabled;
  return (
    <fieldset className="mv-billing" disabled={busy}>
      <section className="card">
        <div className="bill-line">
          <strong style={{ color: 'var(--mv-teal)' }}>Free for everyone</strong>
          <button className="btn btn-ghost" onClick={() => run(() => load())}>
            Refresh billing
          </button>
        </div>
        <p>
          All features remain available. Provider verification and separate release approval are required
          before billing can start.
        </p>
        {data && (
          <label>
            <input
              type="checkbox"
              checked={requested}
              onChange={() =>
                run(
                  () =>
                    fetchJson(base + '/settings', {
                      method: 'PUT',
                      body: { revision: data.settings.revision, monetization_enabled: !requested },
                    }),
                  'Preference saved. Billing remains inactive.',
                )
              }
            />{' '}
            Monetization flag (preparation only)
          </label>
        )}
        <div role="status">{busy ? 'Working...' : message}</div>
      </section>
      {data && (
        <>
          <div className="kpi-grid">
            {Object.entries({
              gross: 'Gross revenue',
              refunds: 'Refunds',
              net: 'Net revenue',
              last30: 'Net in 30 days',
            }).map(([key, text]) => (
              <div className="card" key={key}>
                {text}
                <h3>{money(data.revenue[key])}</h3>
              </div>
            ))}
          </div>
          <section className="card" id="billing-editor">
            <h3>
              {edit ? 'Edit' : 'Create'} {labels[kind].toLowerCase()}
            </h3>
            <div className="bill-line">
              {(Object.keys(labels) as Kind[]).map((k) => (
                <button key={k} className="btn btn-ghost" aria-pressed={kind === k} onClick={() => start(k)}>
                  {labels[k]}
                </button>
              ))}
            </div>
            <form
              key={version}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const get = (k: string) => String(f.get(k) || '');
                const r = {
                  ...edit,
                  kind,
                  name: get('name'),
                  enabled: f.has('enabled'),
                  starts_at: new Date(get('start')).toISOString(),
                  ends_at: get('end') ? new Date(get('end')).toISOString() : null,
                  amount_minor: Math.round(Number(get('price')) * 100),
                  cadence: get('cadence'),
                  discount_percent: Number(get('discount')),
                  trial_days: Number(get('days')),
                  plan_id: get('plan') || null,
                  code: get('code').toUpperCase(),
                  user_id: get('user_id').trim(),
                } as Item;
                if (r.ends_at && r.ends_at <= r.starts_at) return say('End must follow start.');
                run(() => save(r), 'Saved. No payments or access changes.');
              }}
            >
              <label>
                Name
                <input name="name" required maxLength={100} placeholder="e.g. MatchVerse Pro Monthly" defaultValue={edit?.name} />
              </label>
              {kind === 'plan' ? (
                <>
                  <label>
                    Plan type
                    <select name="cadence" defaultValue={edit?.cadence}>
                      {['monthly', 'yearly', 'promotional'].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Price in INR
                    <input
                      name="price"
                      type="number"
                      min="0"
                      max="1000000"
                      step="0.01"
                      required
                      placeholder="e.g. 299"
                      defaultValue={edit ? edit.amount_minor / 100 : undefined}
                    />
                  </label>
                </>
              ) : kind === 'grant' ? (
                <Account value={edit?.user_id} />
              ) : (
                <>
                  <label>
                    Applies to
                    <select name="plan" defaultValue={edit?.plan_id || ''}>
                      <option value="">All plans</option>
                      {data.plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {kind === 'trial' ? (
                    <label>
                      Trial days
                      <input
                        type="number"
                        min="1"
                        max="365"
                        required
                        name="days"
                        placeholder="e.g. 7"
                        defaultValue={edit?.trial_days || 7}
                      />
                    </label>
                  ) : (
                    <label>
                      Discount (%)
                      <input
                        name="discount"
                        type="number"
                        min="1"
                        max="100"
                        required
                        placeholder="e.g. 20"
                        defaultValue={edit?.discount_percent}
                      />
                    </label>
                  )}
                  {kind === 'coupon' && (
                    <div>
                      <label>
                        Coupon code
                        <input
                          name="code"
                          required
                          pattern="[A-Za-z0-9_\-]{4,32}"
                          placeholder="e.g. WELCOME20"
                          defaultValue={edit?.code}
                        />
                      </label>
                      <button
                        className="btn btn-ghost"
                        type="button"
                        onClick={(e) => {
                          (e.currentTarget.form!.elements.namedItem('code') as HTMLInputElement).value =
                            'MV-' + crypto.randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase();
                        }}
                      >
                        Generate code
                      </button>
                    </div>
                  )}
                </>
              )}
              <label>
                Starts (local)
                <input
                  type="datetime-local"
                  step="1"
                  name="start"
                  required
                  defaultValue={local(edit?.starts_at || new Date().toISOString())}
                />
              </label>
              <label>
                Ends (local)
                <input
                  type="datetime-local"
                  step="1"
                  name="end"
                  required={kind === 'grant'}
                  defaultValue={local(edit?.ends_at)}
                />
              </label>
              <label>
                <span>
                  <input name="enabled" type="checkbox" defaultChecked={edit?.enabled} /> Enable during
                  schedule
                </span>
              </label>
              <button className="btn btn-primary">Save {labels[kind].toLowerCase()}</button>
              {edit && (
                <button type="button" className="btn btn-ghost" onClick={() => start(kind)}>
                  Cancel edit
                </button>
              )}
            </form>
          </section>
          <section className="card">
            <h3>Plans, offers and access ({data.total})</h3>
            {!data.total && <p>No records yet. New records are disabled by default.</p>}
            {data.items.map((r) => (
              <div className="bill-row" key={r.id}>
                <div>
                  <strong>{r.name}</strong> / {labels[r.kind]} / {state(r, now)}
                  <p>
                    {r.kind === 'plan'
                      ? money(r.amount_minor) + ' ' + r.cadence
                      : r.kind === 'trial'
                        ? r.trial_days + ' days'
                        : r.kind === 'grant'
                          ? r.user_id
                          : (r.code || '') + ' ' + r.discount_percent + '%'}
                  </p>
                  <small>
                    {new Date(r.starts_at).toLocaleString()} to{' '}
                    {r.ends_at ? new Date(r.ends_at).toLocaleString() : 'no expiry'}
                  </small>
                </div>
                <div className="bill-line">
                  <button
                    className="btn btn-ghost"
                    onClick={() => {
                      start(r.kind, r);
                      document.getElementById('billing-editor')?.scrollIntoView();
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="btn btn-ghost"
                    onClick={() => run(() => save({ ...r, enabled: !r.enabled }), 'Schedule updated.')}
                  >
                    {r.enabled ? 'Disable' : 'Enable'}
                  </button>
                </div>
              </div>
            ))}
            <h3>Verified subscriptions ({data.subscriptionCount})</h3>
            {data.subscriptions.map((s, i) => (
              <p key={i}>
                {s.user_id} / {s.provider} / {s.status} / {new Date(s.ends_at).toLocaleString()}
              </p>
            ))}
            <div className="bill-line">
              <button className="btn btn-ghost" disabled={!page} onClick={() => run(() => load(page - 1))}>
                Previous
              </button>{' '}
              Page {page + 1}
              <button
                className="btn btn-ghost"
                disabled={(page + 1) * 50 >= Math.max(data.total, data.subscriptionCount)}
                onClick={() => run(() => load(page + 1))}
              >
                Next
              </button>
            </div>
          </section>
          <details className="card">
            <summary>Recent billing activity</summary>
            {data.audit.map((a, i) => (
              <p key={i}>
                {new Date(a.created_at).toLocaleString()} / {a.action} / {a.target} / {a.actor}
              </p>
            ))}
          </details>
        </>
      )}
    </fieldset>
  );
}
