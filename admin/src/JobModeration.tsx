import { useState } from 'react';

const choices = ['draft', 'hidden', 'published', 'expired'] as const;
type Choice = (typeof choices)[number];
const labels = { draft: 'Draft', hidden: 'Hide', published: 'Publish', expired: 'Expire' };

export function JobModeration({ title, status, apply }: {
  title: string;
  status: string;
  apply: (choice: Choice) => Promise<void>;
}) {
  const [choice, select] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const current = choices.find(value => value === status);
  const selected = choice ?? current;
  return <fieldset className="job-moderation" disabled={busy}>
    <legend>Current status: {status}</legend>
    <input type="range" min={0} max={choices.length - 1} step={1} value={selected ? choices.indexOf(selected) : 0}
      aria-label={'Moderate ' + title} aria-valuetext={selected ? labels[selected] : 'Choose an action'}
      onChange={event => select(choices[Number(event.target.value)])} />
    <div className="moderation-stops">{choices.map(value =>
      <button key={value} type="button" aria-pressed={value === selected}
        onClick={() => select(value)}>{labels[value]}</button>)}</div>
    <button type="button" className="btn btn-primary" disabled={!choice || choice === status}
      onClick={async () => {
        if (!choice || busy) return;
        setBusy(true);
        try { await apply(choice); } finally { setBusy(false); }
      }}>{busy ? 'Saving...' : choice && choice !== status ? labels[choice] + ' job' : 'Apply change'}</button>
  </fieldset>;
}
