'use client';

import { AlertTriangle, Check, CheckCircle2, Copy, Download, FileSpreadsheet, FlaskConical, Hourglass, Leaf, ListChecks, Mail, Octagon, Play, RefreshCw, ShieldCheck, Sparkles, Timer, Upload, Users, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import InviteDrawer from '@/components/invite-drawer';
import { downloadSample, SAMPLES, type SampleKind } from '@/lib/sample-workbooks';
import { simReplyBody, slaSummary, timerAdvanceMs, type SimKind } from '@/lib/ui-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
type View = any;
type Workflow = 'demo' | 'upload' | 'live';
type ResultTab = 'invites' | 'outbox' | 'audit';

const FOREST = 'bg-[#1B4332] hover:bg-[#14352a] text-white';
const CARD = 'rounded-2xl border border-stone-200/80 bg-white shadow-sm';

/** Visual-only status styling. Internal status values are untouched; only the label is humanised. */
const PILL: Record<string, string> = {
  CONFIRMED: 'bg-[#E8F0EA] text-emerald-900 ring-emerald-900/10',
  ESCALATED: 'bg-amber-50 text-amber-800 ring-amber-700/15',
  ESCALATION_PENDING: 'bg-amber-50 text-amber-800 ring-amber-700/15',
  DECLINED: 'bg-rose-50 text-rose-800 ring-rose-700/10',
  OPT_OUT: 'bg-rose-50 text-rose-700 ring-rose-700/10',
  NO_RESPONSE: 'bg-slate-100 text-slate-600 ring-slate-500/10',
};
const statusPill = (s: string) => PILL[s] ?? 'bg-sky-50 text-sky-800 ring-sky-700/10';
const label = (s: string) => s.replace(/_/g, ' ');
const money = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN')}`);

const AWAITING = ['READY', 'INVITED', 'AWAITING_REPLY', 'NEGOTIATING', 'AWAITING_CLARIFICATION', 'AWAITING_FEE_CONFIRMATION', 'REMINDER_SENT', 'PAUSED'];

function Kpi({ icon: Icon, title, value, hint }: { icon: any; title: string; value: string; hint?: string }) {
  return (
    <div className={`${CARD} flex items-start gap-4 p-5`}>
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E8F0EA] text-[#1B4332]"><Icon size={22} /></div>
      <div className="min-w-0">
        <div className="text-xs font-medium uppercase tracking-wide text-stone-500">{title}</div>
        <div className="mt-1 text-3xl font-semibold tabular-nums text-[#1C1917]">{value}</div>
        {hint && <div className="mt-0.5 text-xs text-stone-500">{hint}</div>}
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [mode, setMode] = useState<'evaluation' | 'live'>('evaluation');
  const [workflow, setWorkflow] = useState<Workflow>('demo');
  const [data, setData] = useState<View | null>(null);
  const [errors, setErrors] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [ks, setKs] = useState<{ paused: boolean; by?: string; reason?: string } | null>(null);
  const [tab, setTab] = useState<ResultTab>('invites');
  const [copied, setCopied] = useState(false);
  const [health, setHealth] = useState<any | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  // Set the value on the DOM node (not as rendered children) so the report is selectable/copyable but is not duplicated as page text.
  useEffect(() => { if (summaryRef.current) summaryRef.current.value = data?.summary_text ?? ''; }, [data, tab]);

  // Live clock for the SLA indicator (only ticks while a campaign is open and unfinished).
  const slaRunning = !!data && !data.report_sent;
  useEffect(() => {
    if (!slaRunning) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [slaRunning]);

  useEffect(() => { fetch('/api/health').then((r) => r.json()).then(setHealth).catch(() => setHealth({ ok: false })); }, []);
  const scope = mode === 'live' ? 'live' : 'simulated';
  const loadKs = useCallback(async () => { try { setKs((await (await fetch(`/api/kill-switch?scope=${scope}`)).json()).state); } catch { /* ignore */ } }, [scope]);
  useEffect(() => { void loadKs(); }, [loadKs]);

  async function call(url: string, init?: RequestInit, keepView = false) {
    setBusy(true);
    try {
      const res = await fetch(url, init);
      const j = await res.json();
      if (res.status === 422) { setErrors({ ...j, kind: 'validation' }); setData(null); } else if (!res.ok) { setErrors({ kind: 'request', errors: [{ message: j.error }] }); } else { setErrors(null); setData(j); if (!keepView) { setTab('invites'); setSelected(null); } }
      return j;
    } finally { setBusy(false); }
  }

  const runDemo = () => call('/api/demo', { method: 'POST' });
  const upload = async (f: File) => {
    const fd = new FormData();
    fd.set('file', f); fd.set('mode', mode);
    if (mode === 'evaluation') {
      // Interactive: launch, but keep timers and replies under the user's control (use the row inspector to simulate them).
      fd.set('launch', 'true'); fd.set('simulate_time', 'false'); fd.set('escalation_policy', 'block_until_resolved');
    }
    await call('/api/campaigns', { method: 'POST', body: fd });
  };
  const refresh = () => data && call(`/api/campaigns/${data.campaign_id}`);
  const launchLive = async () => {
    if (!data || !confirm('Send REAL emails to creators via Gmail now?')) return;
    await call(`/api/campaigns/${data.campaign_id}/launch`, { method: 'POST', body: JSON.stringify({ confirm_live: true }) });
  };
  const resolve = (invite_id: string, decision: string) =>
    call(`/api/campaigns/${data.campaign_id}/escalations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite_id, decision }) }, true);
  const simulate = (kind: SimKind) => {
    if (!data || !selInv) return;
    return call(`/api/campaigns/${data.campaign_id}/replies`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite_id: selInv.invite_id, body: simReplyBody(kind, selInv.max_fee) }) }, true);
  };
  const triggerTimer = () => {
    if (!data || !selInv) return;
    return call(`/api/campaigns/${data.campaign_id}/tick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ advance_ms: timerAdvanceMs(!!selInv.reminder_sent, data.timing) }) }, true);
  };
  const [sampleBusy, setSampleBusy] = useState<SampleKind | null>(null);
  const getSample = async (k: SampleKind) => { setSampleBusy(k); try { await downloadSample(k); } finally { setSampleBusy(null); } };
  const connectGmail = async () => {
    const res = await fetch('/api/gmail/connect');
    const j = await res.json();
    if (res.ok && j.url) window.location.href = j.url; else alert(j.error ?? 'Could not start Gmail connect');
  };
  const toggleKs = async () => {
    const paused = !ks?.paused;
    const reason = prompt(paused ? 'Reason for pausing all automation?' : 'Reason for resuming?') ?? '';
    if (!reason) return;
    const res = await fetch(`/api/kill-switch?scope=${scope}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paused, reason }) });
    if (res.ok) setKs((await res.json()).state); else alert('Not authorised or invalid request');
  };
  const copySummary = async () => {
    try { await navigator.clipboard.writeText(data?.summary_text ?? ''); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard unavailable */ }
  };

  const invs: any[] = data?.invitations ?? [];
  const selInv = selected ? invs.find((i) => i.invite_id === selected) : undefined;
  const awaiting = invs.filter((i) => AWAITING.includes(i.status)).length;
  const escalated = invs.filter((i) => i.status === 'ESCALATED' || i.status === 'ESCALATION_PENDING').length;
  const pendingManager = invs.filter((i) => i.status === 'ESCALATION_PENDING').length;
  const sla = data ? slaSummary({ createdAt: data.created_at, nowMs: now, reportSentAt: data.report_sent_at ?? null, awaitingCreators: awaiting, pendingManager }) : null;
  const slaTone = { finished: 'bg-[#E8F0EA] text-emerald-900 ring-emerald-900/10', on_track: 'bg-sky-50 text-sky-800 ring-sky-700/10', at_risk: 'bg-amber-50 text-amber-800 ring-amber-700/15', breached: 'bg-rose-50 text-rose-800 ring-rose-700/10' };
  const engineReady = health?.ok === true;
  const gmailPill = mode === 'live' ? (health?.gmail_configured ? 'Gmail Connected' : 'Gmail Not Configured') : 'Simulated';

  const segments: { id: Workflow; text: string; icon: any }[] = [
    { id: 'demo', text: 'Demo Simulation', icon: FlaskConical },
    { id: 'upload', text: 'Upload Campaign (.xlsx)', icon: FileSpreadsheet },
    { id: 'live', text: 'Live Gmail & Auth', icon: Mail },
  ];

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#1C1917]">
      {/* ---- Top navigation ---- */}
      <header className="sticky top-0 z-10 border-b border-stone-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex items-center gap-3">
            <div className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-[#1B4332] text-white">
              <Leaf size={20} /><Sparkles size={11} className="absolute -right-1 -top-1 text-amber-300" />
            </div>
            <div>
              <h1 className="text-lg font-semibold leading-tight tracking-tight">Glowleaf Creator Copilot</h1>
              <p className="text-xs text-stone-500">Skincare creator outreach · negotiation · reporting</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F0EA] px-3 py-1 text-xs font-medium text-emerald-900 ring-1 ring-emerald-900/10">
              <span className={`h-1.5 w-1.5 rounded-full ${engineReady ? 'bg-emerald-600' : 'bg-stone-400'}`} />{engineReady ? 'Engine Ready' : 'Engine Offline'}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-3 py-1 text-xs font-medium text-stone-700 ring-1 ring-stone-300/50">
              <Mail size={12} />{gmailPill}
            </span>
            <button
              onClick={toggleKs}
              title="Halts every email, reminder and negotiation. Replies received meanwhile are kept."
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold tracking-wide transition ${ks?.paused ? 'bg-rose-700 text-white hover:bg-rose-800' : 'border border-amber-400/70 bg-amber-50/60 text-amber-800 hover:bg-amber-50'}`}
            >
              <Octagon size={13} />{ks?.paused ? 'RESUME AUTOMATION' : 'PAUSE ALL AUTOMATION'}<span className="font-normal opacity-70">({scope})</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-8">
        {ks?.paused && (
          <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
            <Octagon size={18} className="mt-0.5 shrink-0" />
            <div>Automation is PAUSED by {ks.by}: {ks.reason}. No emails, negotiations or reminders will run.</div>
          </div>
        )}

        {/* ---- KPI strip ---- */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Campaign summary">
          <Kpi icon={Users} title="Total Invitations" value={data ? String(data.counts.total) : '—'} hint={data ? `${data.counts.declined} declined / opted out` : 'No campaign loaded'} />
          <Kpi icon={CheckCircle2} title="Confirmed" value={data ? String(data.counts.confirmed) : '—'} hint={data ? `${data.counts.no_response} no response` : undefined} />
          <Kpi icon={Hourglass} title="Awaiting / Escalated" value={data ? `${awaiting} / ${escalated}` : '—'} hint={data ? 'in flight · needing a manager' : undefined} />
          <Kpi icon={Wallet} title="Confirmed Spend (₹)" value={data ? Number(data.total_confirmed_spend ?? 0).toLocaleString('en-IN') : '—'} hint={data ? `Standard vs agreed below` : undefined} />
        </section>

        {/* ---- Action & mode bar ---- */}
        <section className={`${CARD} p-6`}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div role="tablist" className="inline-flex rounded-xl bg-stone-100 p-1">
              {segments.map((s) => (
                <button key={s.id} role="tab" aria-selected={workflow === s.id} onClick={() => setWorkflow(s.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition ${workflow === s.id ? 'bg-white text-[#1B4332] shadow-sm' : 'text-stone-600 hover:text-stone-900'}`}>
                  <s.icon size={15} />{s.text}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm text-stone-600">
              Mode
              <select value={mode} onChange={(e) => setMode(e.target.value as any)} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 focus:border-[#1B4332] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20">
                <option value="evaluation">Simulated (no real email)</option>
                <option value="live">Live Gmail</option>
              </select>
            </label>
          </div>

          <div className="mt-6">
            <div className={`${workflow === 'demo' ? 'flex' : 'hidden'} flex-wrap items-center justify-between gap-4`}>
              <div>
                <h2 className="text-base font-semibold">Demo simulation</h2>
                <p className="mt-1 max-w-xl text-sm text-stone-500">14 fictional creators covering every branch — acceptance, counters, rejection, unclear replies, exclusivity, ad rights, opt-out and silence. No real email is sent.</p>
              </div>
              <button disabled={busy} onClick={runDemo} className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold shadow-sm transition disabled:opacity-50 ${FOREST}`}>
                <FlaskConical size={16} /> Run demo
              </button>
            </div>

            <div className={workflow === 'upload' ? 'block' : 'hidden'}>
              <h2 className="text-base font-semibold">Upload a campaign workbook</h2>
              <p className="mt-1 text-sm text-stone-500">Sheets <b>Creators</b> and <b>Invitations</b>. The whole file is validated before any creator is contacted. Current mode: <b>{mode === 'live' ? 'Live Gmail' : 'Simulated'}</b>.</p>
              <label className="mt-4 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-stone-300 bg-[#FAF9F6] px-6 py-10 text-center transition hover:border-[#1B4332] hover:bg-[#E8F0EA]/40">
                <Upload size={22} className="text-[#1B4332]" />
                <span className="text-sm font-medium">Choose file</span>
                <span className="text-xs text-stone-500">.xlsx · Creators + Invitations sheets</span>
                <input type="file" accept=".xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
              </label>
              <div className="mt-4 rounded-xl border border-stone-200/80 bg-[#FAF9F6] p-4">
                <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">Sample workbooks for testing</div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(Object.keys(SAMPLES) as SampleKind[]).map((k) => (
                    <button key={k} type="button" onClick={() => getSample(k)} disabled={sampleBusy === k} title={SAMPLES[k].blurb}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 transition hover:border-[#1B4332] hover:bg-[#E8F0EA] disabled:opacity-50">
                      <Download size={13} className="text-[#1B4332]" />{SAMPLES[k].label}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs text-stone-500">Download, then upload it above. In Simulated mode an uploaded campaign stays in progress so you can click a row and simulate replies, reminders and manager decisions.</p>
              </div>
            </div>

            <div className={workflow === 'live' ? 'block' : 'hidden'}>
              <h2 className="flex items-center gap-2 text-base font-semibold"><ShieldCheck size={16} className="text-[#1B4332]" /> Gmail connection</h2>
              <p className="mt-1 max-w-2xl text-sm text-stone-500">Grant send and read-only access once. Choose <b>Live Gmail</b> in the Mode menu, then upload a workbook on the Upload tab. Live campaigns still need an explicit launch confirmation before any real email is sent.</p>
              <button onClick={connectGmail} className={`mt-4 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold shadow-sm ${FOREST}`}><Mail size={15} /> Connect Gmail</button>
            </div>
          </div>
        </section>

        {/* ---- Errors ---- */}
        {errors && (
          <section className="rounded-2xl border border-rose-200 bg-rose-50/70 p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-rose-900">
              <AlertTriangle size={18} /> {errors.kind === 'validation' ? 'Campaign blocked — no creator was contacted' : 'Request failed'}
            </h2>
            <ul className="mt-3 list-disc space-y-1 pl-6 text-sm text-rose-900">
              {(errors.errors ?? []).map((e: any, i: number) => <li key={i}>{e.sheet ? `${e.sheet}${e.row ? ` row ${e.row}` : ''}: ` : ''}{e.message}</li>)}
            </ul>
            {(errors.warnings ?? []).length > 0 && <p className="mt-3 text-xs text-amber-800">Warnings: {errors.warnings.map((w: any) => w.message).join(' · ')}</p>}
          </section>
        )}

        {/* ---- Results ---- */}
        {!data && !errors && (
          <section className={`${CARD} flex flex-col items-center gap-2 px-6 py-16 text-center`}>
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F0EA] text-[#1B4332]"><Leaf size={22} /></div>
            <h2 className="text-base font-semibold">No campaign yet</h2>
            <p className="max-w-md text-sm text-stone-500">Run the demo simulation or upload a campaign workbook to see negotiations, fees and the final report here.</p>
          </section>
        )}

        {data && (
          <section className={`${CARD} overflow-hidden`}>
            <div className="flex flex-wrap items-center gap-3 border-b border-stone-200/80 px-6 py-4">
              <h2 className="text-lg font-semibold">{data.campaign_name}</h2>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${data.simulated ? 'bg-sky-50 text-sky-800 ring-sky-700/10' : 'bg-rose-50 text-rose-800 ring-rose-700/10'}`}>{data.simulated ? `SIMULATED (${data.execution_mode})` : 'LIVE'}</span>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-semibold text-stone-700 ring-1 ring-stone-300/50">{data.status}</span>
              {data.report_sent && <span className="inline-flex items-center gap-1 text-xs text-emerald-800"><CheckCircle2 size={14} /> Report sent</span>}
              <div className="ml-auto flex items-center gap-2">
                <button onClick={refresh} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100"><RefreshCw size={14} /> Refresh</button>
                {data.status === 'READY' && <button onClick={launchLive} className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold ${FOREST}`}><Play size={14} /> Launch</button>}
              </div>
            </div>

            {sla && (
              <div className="flex flex-wrap items-center gap-3 border-b border-stone-200/80 bg-stone-50/60 px-6 py-3">
                <span title="The 2-hour target covers our processing. Creator replies and manager approvals are dependencies outside our control." className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 tabular-nums ${slaTone[sla.state]}`}>
                  <Timer size={13} />SLA · {sla.headline}
                </span>
                <span className="text-xs text-stone-500">{sla.note}</span>
                <button onClick={() => setTab('audit')} className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-medium text-stone-700 ring-1 ring-stone-300/60 hover:bg-stone-100">
                  <ListChecks size={13} className="text-[#1B4332]" />{data.audit.length} audit events
                </button>
              </div>
            )}

            <div className="flex gap-1 border-b border-stone-200/80 px-4 pt-3">
              {([['invites', 'Invitations'], ['outbox', 'Outbox'], ['audit', 'Audit trail']] as [ResultTab, string][]).map(([id, text]) => (
                <button key={id} onClick={() => setTab(id)} className={`-mb-px rounded-t-lg border-b-2 px-4 py-2 text-sm font-medium transition ${tab === id ? 'border-[#1B4332] text-[#1B4332]' : 'border-transparent text-stone-500 hover:text-stone-800'}`}>{text}</button>
              ))}
            </div>

            {tab === 'invites' && (
              <div className="space-y-6 p-6">
                <div className="overflow-x-auto rounded-xl border border-stone-200/80">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
                      <tr>{['Invite', 'Creator', 'Status', 'Standard', 'Max', 'Agreed', ''].map((h, i) => <th key={h + i} className={`px-4 py-3 font-medium ${i >= 3 && i <= 5 ? 'text-right' : ''}`}>{h}</th>)}</tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {invs.map((i) => (
                        <tr key={i.invite_id} onClick={() => setSelected(i.invite_id)} onKeyDown={(e) => { if (e.key === 'Enter') setSelected(i.invite_id); }} tabIndex={0} aria-label={`Inspect ${i.creator_name}`} className="cursor-pointer hover:bg-stone-50/60 focus:bg-stone-50 focus:outline-none">
                          <td className="px-4 py-3 font-mono text-xs text-stone-600">{i.invite_id}</td>
                          <td className="px-4 py-3 font-medium">{i.creator_name}</td>
                          <td className="px-4 py-3"><span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${statusPill(i.status)}`}>{label(i.status)}</span></td>
                          <td className="px-4 py-3 text-right tabular-nums text-stone-600">{money(i.standard_fee)}</td>
                          <td className="px-4 py-3 text-right tabular-nums text-stone-600">{money(i.max_fee)}</td>
                          <td className={`px-4 py-3 text-right tabular-nums ${i.final_agreed_fee ? 'font-semibold text-emerald-900' : 'text-stone-400'}`}>{money(i.final_agreed_fee)}</td>
                          <td className="space-x-1.5 whitespace-nowrap px-4 py-3 text-right">
                            {i.status === 'ESCALATION_PENDING' && (
                              <>
                                <button onClick={(e) => { e.stopPropagation(); resolve(i.invite_id, 'APPROVE'); }} className="rounded-lg bg-[#1B4332] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#14352a]">APPROVE</button>
                                <button onClick={(e) => { e.stopPropagation(); resolve(i.invite_id, 'REJECT'); }} className="rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50">REJECT</button>
                                <button onClick={(e) => { e.stopPropagation(); resolve(i.invite_id, 'HANDLE_MANUALLY'); }} className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50">HANDLE_MANUALLY</button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-xl border border-stone-200/80 bg-[#FAF9F6] p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold">Creator outreach summary</h3>
                      <p className="text-xs text-stone-500">{data.report_sent ? 'The exact one-line-per-creator report emailed to the manager.' : 'Live preview. The report is emailed only once every invitation is final; in-flight rows show their current status.'}</p>
                    </div>
                    <button onClick={copySummary} className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50">
                      {copied ? <><Check size={13} className="text-emerald-700" /> Copied</> : <><Copy size={13} /> Copy</>}
                    </button>
                  </div>
                  <textarea ref={summaryRef} readOnly defaultValue="" rows={Math.min(16, Math.max(4, invs.length + 1))} spellCheck={false} aria-label="Creator outreach summary text"
                    className="w-full resize-y rounded-lg border border-stone-200 bg-white p-4 font-mono text-sm leading-relaxed text-[#1C1917] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20" />
                </div>
              </div>
            )}

            {tab === 'outbox' && (
              <div className="space-y-2 p-6">
                {data.outbox.map((m: any, i: number) => (
                  <details key={i} className="rounded-xl border border-stone-200/80 bg-white p-4 text-sm open:bg-stone-50/50">
                    <summary className="cursor-pointer"><b>{m.subject}</b> → {m.to} <span className="text-xs text-stone-500">({m.kind})</span></summary>
                    <pre className="mt-3 whitespace-pre-wrap font-mono text-xs leading-relaxed text-stone-700">{m.body}</pre>
                  </details>
                ))}
                {data.summary_email && <pre className="whitespace-pre-wrap rounded-xl border border-emerald-900/10 bg-[#E8F0EA] p-4 font-mono text-xs leading-relaxed text-emerald-950">{`Subject: ${data.summary_email.subject}\n\n${data.summary_email.body}`}</pre>}
              </div>
            )}

            {tab === 'audit' && (
              <ol className="space-y-1 p-6 font-mono text-xs leading-relaxed text-stone-700">
                {data.audit.map((a: any, i: number) => <li key={i}><span className="text-stone-400">{a.at.slice(11, 19)}</span> [{a.actor}] {a.invite_id ?? '-'} <span className="font-semibold text-[#1B4332]">{a.action}</span>: {a.reason}</li>)}
              </ol>
            )}
          </section>
        )}
      </main>

      {data && selInv && (
        <InviteDrawer data={data} invite={selInv} statusClass={statusPill(selInv.status)} busy={busy} onClose={() => setSelected(null)}
          onSimulate={simulate} onTimer={triggerTimer} onResolve={(d) => resolve(selInv.invite_id, d)} />
      )}
    </div>
  );
}
