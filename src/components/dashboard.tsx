'use client';

import { AlertTriangle, CheckCircle2, FlaskConical, Octagon, Play, RefreshCw, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

/* eslint-disable @typescript-eslint/no-explicit-any */
type View = any;

const BADGE: Record<string, string> = {
  CONFIRMED: 'bg-emerald-100 text-emerald-800', DECLINED: 'bg-rose-100 text-rose-800', NO_RESPONSE: 'bg-stone-200 text-stone-700',
  ESCALATED: 'bg-amber-100 text-amber-800', ESCALATION_PENDING: 'bg-amber-100 text-amber-800', OPT_OUT: 'bg-purple-100 text-purple-800',
};

export default function Dashboard() {
  const [apiKey, setApiKey] = useState('');
  const [mode, setMode] = useState<'evaluation' | 'live'>('evaluation');
  const [data, setData] = useState<View | null>(null);
  const [errors, setErrors] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [ks, setKs] = useState<{ paused: boolean; by?: string; reason?: string } | null>(null);
  const [tab, setTab] = useState<'invites' | 'outbox' | 'audit'>('invites');

  const headers = useCallback((): Record<string, string> => (apiKey ? { 'x-api-key': apiKey } : {}), [apiKey]);
  useEffect(() => { try { setApiKey(localStorage.getItem('glow_key') ?? ''); } catch { /* ignore */ } }, []);
  const scope = mode === 'live' ? 'live' : 'simulated';
  const loadKs = useCallback(async () => { try { setKs((await (await fetch(`/api/kill-switch?scope=${scope}`, { headers: apiKey ? { 'x-api-key': apiKey } : {} })).json()).state); } catch { /* ignore */ } }, [scope, apiKey]);
  useEffect(() => { void loadKs(); }, [loadKs]);

  async function call(url: string, init?: RequestInit) {
    setBusy(true);
    try {
      const res = await fetch(url, { ...init, headers: { ...(init?.headers as object), ...headers() } });
      const j = await res.json();
      if (res.status === 422) { setErrors(j); setData(null); } else if (!res.ok) { setErrors({ errors: [{ message: j.error }] }); } else { setErrors(null); setData(j); }
      return j;
    } finally { setBusy(false); }
  }

  const runDemo = () => call('/api/demo', { method: 'POST' });
  const upload = async (f: File) => {
    const fd = new FormData();
    fd.set('file', f); fd.set('mode', mode);
    if (mode === 'evaluation') fd.set('launch', 'true');
    await call('/api/campaigns', { method: 'POST', body: fd });
  };
  const refresh = () => data && call(`/api/campaigns/${data.campaign_id}`);
  const launchLive = async () => {
    if (!data || !confirm('Send REAL emails to creators via Gmail now?')) return;
    await call(`/api/campaigns/${data.campaign_id}/launch`, { method: 'POST', body: JSON.stringify({ confirm_live: true }) });
  };
  const resolve = (invite_id: string, decision: string) =>
    call(`/api/campaigns/${data.campaign_id}/escalations`, { method: 'POST', body: JSON.stringify({ invite_id, decision }) });
  const connectGmail = async () => {
    const res = await fetch('/api/gmail/connect', { headers: headers() });
    const j = await res.json();
    if (res.ok && j.url) window.location.href = j.url; else alert(j.error ?? 'Could not start Gmail connect');
  };
  const toggleKs = async () => {
    const paused = !ks?.paused;
    const reason = prompt(paused ? 'Reason for pausing all automation?' : 'Reason for resuming?') ?? '';
    if (!reason) return;
    const res = await fetch(`/api/kill-switch?scope=${scope}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers() }, body: JSON.stringify({ paused, reason }) });
    if (res.ok) setKs((await res.json()).state); else alert('Not authorised or invalid request');
  };

  return (
    <main className="mx-auto max-w-6xl space-y-5 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Glowleaf Creator Copilot</h1>
          <p className="text-sm text-stone-500">Upload a campaign → validate → outreach → negotiate within limits → one summary.</p>
        </div>
        <button onClick={toggleKs} className={`flex items-center gap-2 rounded-lg px-4 py-2 font-semibold text-white ${ks?.paused ? 'bg-emerald-600' : 'bg-red-600'}`}>
          <Octagon size={18} /> {ks?.paused ? 'RESUME AUTOMATION' : 'PAUSE ALL AUTOMATION'} ({scope})
        </button>
      </header>
      {ks?.paused && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-800">Automation is PAUSED by {ks.by}: {ks.reason}. No emails, negotiations or reminders will run.</div>}

      <section className="grid gap-4 rounded-xl border bg-white p-4 md:grid-cols-3">
        <div className="space-y-2">
          <h2 className="font-medium">Demo simulation</h2>
          <p className="text-xs text-stone-500">14 fictional creators covering every branch. No real email.</p>
          <button disabled={busy} onClick={runDemo} className="flex items-center gap-2 rounded-lg bg-stone-900 px-3 py-2 text-sm text-white disabled:opacity-50"><FlaskConical size={16} /> Run demo</button>
        </div>
        <div className="space-y-2">
          <h2 className="font-medium">Upload campaign file (.xlsx)</h2>
          <select value={mode} onChange={(e) => setMode(e.target.value as any)} className="rounded border px-2 py-1 text-sm">
            <option value="evaluation">Simulated (no real email)</option>
            <option value="live">Live Gmail (manager only)</option>
          </select>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-sm hover:bg-stone-50">
            <Upload size={16} /> Choose file
            <input type="file" accept=".xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
          </label>
        </div>
        <div className="space-y-2">
          <h2 className="font-medium">Manager API key</h2>
          <input type="password" value={apiKey} placeholder="only needed for live mode" onChange={(e) => { setApiKey(e.target.value); try { localStorage.setItem('glow_key', e.target.value); } catch { /* ignore */ } }} className="w-full rounded border px-2 py-1 text-sm" />
          <button onClick={connectGmail} className="text-xs text-blue-700 underline">Connect Gmail</button>
        </div>
      </section>

      {errors && (
        <section className="rounded-xl border border-red-200 bg-red-50 p-4">
          <h2 className="flex items-center gap-2 font-medium text-red-800"><AlertTriangle size={18} /> Campaign blocked — no creator was contacted</h2>
          <ul className="mt-2 list-disc pl-5 text-sm text-red-900">
            {(errors.errors ?? []).map((e: any, i: number) => <li key={i}>{e.sheet ? `${e.sheet}${e.row ? ` row ${e.row}` : ''}: ` : ''}{e.message}</li>)}
          </ul>
          {(errors.warnings ?? []).length > 0 && <p className="mt-2 text-xs text-amber-800">Warnings: {errors.warnings.map((w: any) => w.message).join(' · ')}</p>}
        </section>
      )}

      {data && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-medium">{data.campaign_name}</h2>
            <span className={`rounded px-2 py-0.5 text-xs font-semibold ${data.simulated ? 'bg-sky-100 text-sky-800' : 'bg-red-100 text-red-800'}`}>{data.simulated ? `SIMULATED (${data.execution_mode})` : 'LIVE'}</span>
            <span className="rounded bg-stone-200 px-2 py-0.5 text-xs">{data.status}</span>
            <button onClick={refresh} className="ml-auto flex items-center gap-1 text-sm text-stone-600"><RefreshCw size={14} /> Refresh</button>
            {data.status === 'READY' && <button onClick={launchLive} className="flex items-center gap-1 rounded bg-red-600 px-3 py-1 text-sm text-white"><Play size={14} /> Launch</button>}
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[['Total', data.counts.total], ['Confirmed', data.counts.confirmed], ['Declined/Opt-out', data.counts.declined], ['No response', data.counts.no_response], ['Escalated', data.counts.escalated]].map(([k, v]) => (
              <div key={k as string} className="rounded-xl border bg-white p-3"><div className="text-xs text-stone-500">{k}</div><div className="text-2xl font-semibold">{v}</div></div>
            ))}
          </div>
          <div className="text-sm text-stone-600">Confirmed spend: <b>{data.currency} {data.total_confirmed_spend?.toLocaleString()}</b> · {data.report_sent ? <span className="text-emerald-700"><CheckCircle2 className="inline" size={14} /> Summary sent</span> : 'Summary not sent yet (waiting on creators / manager)'}</div>

          <div className="flex gap-2 text-sm">
            {(['invites', 'outbox', 'audit'] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={`rounded px-3 py-1 ${tab === t ? 'bg-stone-900 text-white' : 'bg-white border'}`}>{t}</button>)}
          </div>

          {tab === 'invites' && (
            <div className="overflow-x-auto rounded-xl border bg-white">
              <table className="w-full text-left text-sm">
                <thead className="bg-stone-100 text-xs uppercase text-stone-500"><tr>{['Invite', 'Creator', 'Status', 'Std / Max', 'Offered', 'Agreed', ''].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
                <tbody>
                  {data.invitations.map((i: any) => (
                    <tr key={i.invite_id} className="border-t">
                      <td className="p-2 font-mono">{i.invite_id}</td>
                      <td className="p-2">{i.creator_name}</td>
                      <td className="p-2"><span className={`rounded px-2 py-0.5 text-xs ${BADGE[i.status] ?? 'bg-blue-50 text-blue-800'}`}>{i.status}</span></td>
                      <td className="p-2">{i.standard_fee} / {i.max_fee}</td>
                      <td className="p-2">{i.offered_fee}</td>
                      <td className="p-2">{i.final_agreed_fee ?? '—'}</td>
                      <td className="space-x-1 p-2">
                        {i.status === 'ESCALATION_PENDING' && ['APPROVE', 'REJECT', 'HANDLE_MANUALLY'].map((d) => <button key={d} onClick={() => resolve(i.invite_id, d)} className="rounded border px-2 py-0.5 text-xs hover:bg-stone-100">{d}</button>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === 'outbox' && (
            <div className="space-y-2">
              {data.outbox.map((m: any, i: number) => (
                <details key={i} className="rounded-lg border bg-white p-3 text-sm"><summary className="cursor-pointer"><b>{m.subject}</b> → {m.to} <span className="text-xs text-stone-500">({m.kind})</span></summary><pre className="mt-2 whitespace-pre-wrap text-xs text-stone-700">{m.body}</pre></details>
              ))}
              {data.summary_email && <pre className="rounded-lg border bg-emerald-50 p-3 text-xs">{`Subject: ${data.summary_email.subject}\n\n${data.summary_email.body}`}</pre>}
            </div>
          )}
          {tab === 'audit' && (
            <ol className="space-y-1 rounded-xl border bg-white p-3 font-mono text-xs">
              {data.audit.map((a: any, i: number) => <li key={i}><span className="text-stone-400">{a.at.slice(11, 19)}</span> [{a.actor}] {a.invite_id ?? '-'} {a.action}: {a.reason}</li>)}
            </ol>
          )}
        </section>
      )}
    </main>
  );
}
