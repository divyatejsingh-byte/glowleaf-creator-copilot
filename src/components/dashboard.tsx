'use client';

import { AlertTriangle, Check, CheckCircle2, Copy, Download, FileSpreadsheet, FlaskConical, Hourglass, Leaf, ListChecks, Loader2, Mail, Octagon, Play, RefreshCw, ScanLine, ShieldCheck, Sparkles, Timer, Upload, Users, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import AnalyticsBar from '@/components/analytics-bar';
import CampaignHistory from '@/components/campaign-history';
import CampaignSwitcher, { type CampaignRow } from '@/components/campaign-switcher';
import CreatorTable from '@/components/creator-table';
import InviteDrawer from '@/components/invite-drawer';
import { clock, computeAnalytics } from '@/lib/dashboard-helpers';
import { downloadSample, SAMPLES, type SampleKind } from '@/lib/sample-workbooks';
import { simReplyBody, slaSummary, timerAdvanceMs, type SimKind } from '@/lib/ui-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
type View = any;
type Workflow = 'demo' | 'upload' | 'live';
type ResultTab = 'invites' | 'outbox' | 'audit';
interface Stats { ignored_unmatched: number; last_scan_at: string | null }

const FOREST = 'bg-[#1B4332] hover:bg-[#14352a] text-white';
const CARD = 'rounded-2xl border border-stone-200/80 bg-white shadow-sm';
const AUTO_SCAN_MS = 30_000;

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
  // Campaign switcher state: which campaign is open ('all' = history and combined numbers).
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [pick, setPick] = useState<'all' | string>('all');
  const [overview, setOverview] = useState<View[]>([]);
  const [stats, setStats] = useState<Stats>({ ignored_unmatched: 0, last_scan_at: null });
  // Scan now / auto-scan.
  const [lastScan, setLastScan] = useState<number | null>(null);
  const [scanNote, setScanNote] = useState('');
  const [scanning, setScanning] = useState(false);
  const [autoScan, setAutoScan] = useState(false);
  const scanningRef = useRef(false);
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  // Set the value on the DOM node (not as rendered children) so the report is selectable/copyable but is not duplicated as page text.
  useEffect(() => { if (summaryRef.current) summaryRef.current.value = data?.summary_text ?? ''; }, [data, tab, pick]);

  const single: View | null = pick !== 'all' ? data : null;

  // Live clock for the SLA indicator (only ticks while a campaign is open and unfinished).
  const slaRunning = !!single && !single.report_sent;
  useEffect(() => {
    if (!slaRunning) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [slaRunning]);

  useEffect(() => { fetch('/api/health').then((r) => r.json()).then(setHealth).catch(() => setHealth({ ok: false })); }, []);
  const scope = mode === 'live' ? 'live' : 'simulated';
  const loadKs = useCallback(async () => { try { setKs((await (await fetch(`/api/kill-switch?scope=${scope}`)).json()).state); } catch { /* ignore */ } }, [scope]);
  useEffect(() => { void loadKs(); }, [loadKs]);

  // ---- campaign list (existing API), overview (combined views) and scan stats ----
  const loadList = useCallback(async () => {
    try {
      const r = await fetch('/api/campaigns');
      if (!r.ok) return;
      const rows: CampaignRow[] = (await r.json()).campaigns ?? [];
      setCampaigns([...rows].sort((a, b) => b.created_at.localeCompare(a.created_at)));
    } catch { /* ignore */ }
  }, []);
  const loadOverview = useCallback(async () => {
    try {
      const r = await fetch('/api/overview?limit=10');
      if (!r.ok) return;
      const j = await r.json();
      setOverview(j.campaigns ?? []);
      setStats(j.stats ?? { ignored_unmatched: 0, last_scan_at: null });
    } catch { /* ignore */ }
  }, []);
  useEffect(() => { void loadList(); void loadOverview(); }, [loadList, loadOverview]);

  async function call(url: string, init?: RequestInit, keepView = false) {
    setBusy(true);
    try {
      const res = await fetch(url, init);
      const j = await res.json();
      if (res.status === 422) { setErrors({ ...j, kind: 'validation' }); setData(null); } else if (!res.ok) { setErrors({ kind: 'request', errors: [{ message: j.error }] }); } else {
        setErrors(null); setData(j);
        if (!keepView) { setTab('invites'); setSelected(null); if (j.campaign_id) setPick(j.campaign_id); void loadList(); void loadOverview(); }
      }
      return j;
    } finally { setBusy(false); }
  }

  const choose = async (v: 'all' | string) => {
    setSelected(null); setErrors(null); setTab('invites');
    if (v === 'all') { setPick('all'); await loadOverview(); return; }
    setPick(v);
    try { const r = await fetch(`/api/campaigns/${v}`); if (r.ok) setData(await r.json()); } catch { /* ignore */ }
  };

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
  const refresh = () => single && call(`/api/campaigns/${single.campaign_id}`, undefined, true);
  const launchLive = async () => {
    if (!single || !confirm('Send REAL emails to creators via Gmail now?')) return;
    await call(`/api/campaigns/${single.campaign_id}/launch`, { method: 'POST', body: JSON.stringify({ confirm_live: true }) }, true);
  };
  const resolve = (invite_id: string, decision: string) =>
    call(`/api/campaigns/${single.campaign_id}/escalations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite_id, decision }) }, true);
  const simulate = (kind: SimKind) => {
    if (!single || !selInv) return;
    return call(`/api/campaigns/${single.campaign_id}/replies`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invite_id: selInv.invite_id, body: simReplyBody(kind, selInv.max_fee) }) }, true);
  };
  const triggerTimer = () => {
    if (!single || !selInv) return;
    return call(`/api/campaigns/${single.campaign_id}/tick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ advance_ms: timerAdvanceMs(!!selInv.reminder_sent, single.timing) }) }, true);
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
    try { await navigator.clipboard.writeText(single?.summary_text ?? ''); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard unavailable */ }
  };

  // ---- Scan now: checks the inbox (live) or runs the timers (simulated) immediately, then refreshes what is on screen ----
  const scan = async () => {
    if (scanningRef.current) return;
    scanningRef.current = true; setScanning(true);
    let note = '';
    try {
      const gmail = mode === 'live' || (!!single && !single.simulated);
      if (gmail) {
        const r = await fetch('/api/gmail/poll', { method: 'POST' });
        const j = await r.json().catch(() => ({}));
        note = !r.ok ? (j.error ?? 'Scan failed') : j.errors?.length ? 'Scanned with errors' : j.inbound > 0 ? `${j.inbound} new repl${j.inbound === 1 ? 'y' : 'ies'}` : 'No new replies';
      } else if (single) {
        const r = await fetch(`/api/campaigns/${single.campaign_id}/tick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        if (r.ok) { setData(await r.json()); note = 'Timers checked'; } else note = 'Scan failed';
      } else note = 'Nothing open to scan';
      if (single && gmail) { const r = await fetch(`/api/campaigns/${single.campaign_id}`); if (r.ok) setData(await r.json()); }
      await Promise.all([loadList(), loadOverview()]);
    } catch { note = 'Scan failed'; } finally {
      setScanNote(note); setLastScan(Date.now()); scanningRef.current = false; setScanning(false);
    }
  };
  const scanRef = useRef(scan);
  scanRef.current = scan;

  useEffect(() => { try { setAutoScan(localStorage.getItem('glow_autoscan') === '1'); } catch { /* ignore */ } }, []);
  useEffect(() => { try { localStorage.setItem('glow_autoscan', autoScan ? '1' : '0'); } catch { /* ignore */ } }, [autoScan]);
  useEffect(() => {
    if (!autoScan) return;
    const id = setInterval(() => { void scanRef.current(); }, AUTO_SCAN_MS);
    return () => clearInterval(id);
  }, [autoScan]);

  const shown: View[] = single ? [single] : pick === 'all' ? overview : [];
  const an = computeAnalytics(shown);
  const hasData = shown.length > 0;
  const ignoredTotal = (pick === 'all' || (single && !single.simulated) ? stats.ignored_unmatched : 0) + an.ignoredMismatch;

  const invs: any[] = single?.invitations ?? [];
  const selInv = selected ? invs.find((i) => i.invite_id === selected) : undefined;
  const awaitingCreators = invs.filter((i) => ['READY', 'INVITED', 'AWAITING_REPLY', 'NEGOTIATING', 'AWAITING_CLARIFICATION', 'AWAITING_FEE_CONFIRMATION', 'REMINDER_SENT', 'PAUSED'].includes(i.status)).length;
  const pendingManager = invs.filter((i) => i.status === 'ESCALATION_PENDING').length;
  const sla = single ? slaSummary({ createdAt: single.created_at, nowMs: now, reportSentAt: single.report_sent_at ?? null, awaitingCreators, pendingManager }) : null;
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
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-[#1B4332] text-white">
              <Leaf size={20} /><Sparkles size={11} className="absolute -right-1 -top-1 text-amber-300" />
            </div>
            <div>
              <h1 className="text-lg font-semibold leading-tight tracking-tight">Glowleaf Creator Copilot</h1>
              <p className="text-xs text-stone-500">Skincare creator outreach, negotiation and reporting</p>
            </div>
            <CampaignSwitcher campaigns={campaigns} value={pick} onChange={choose} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8F0EA] px-3 py-1 text-xs font-medium text-emerald-900 ring-1 ring-emerald-900/10">
              <span className={`h-1.5 w-1.5 rounded-full ${engineReady ? 'bg-emerald-600' : 'bg-stone-400'}`} />{engineReady ? 'Engine Ready' : 'Engine Offline'}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-3 py-1 text-xs font-medium text-stone-700 ring-1 ring-stone-300/50">
              <Mail size={12} />{gmailPill}
            </span>
            <div className="flex items-center gap-2 rounded-full border border-stone-300 bg-white py-1 pl-1 pr-3">
              <button onClick={scan} disabled={scanning} title="Check the inbox now (live) or run the timers (simulated)"
                className="inline-flex items-center gap-1.5 rounded-full bg-[#1B4332] px-3 py-1 text-xs font-semibold text-white hover:bg-[#14352a] disabled:opacity-60">
                {scanning ? <Loader2 size={13} className="animate-spin" /> : <ScanLine size={13} />}Scan now
              </button>
              <span className="text-[11px] tabular-nums text-stone-500" aria-live="polite">{lastScan ? `Last scanned ${clock(lastScan)}${scanNote ? ` · ${scanNote}` : ''}` : 'Not scanned yet'}</span>
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-stone-600" title={`Scan every ${AUTO_SCAN_MS / 1000} seconds while this tab is open`}>
                <input type="checkbox" role="switch" checked={autoScan} onChange={(e) => setAutoScan(e.target.checked)} className="h-3.5 w-3.5 accent-[#1B4332]" />Auto
              </label>
            </div>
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
          <Kpi icon={Users} title="Total Invitations" value={hasData ? String(an.kpis.total) : '—'} hint={hasData ? `${an.kpis.declined} declined / opted out` : 'No campaign loaded'} />
          <Kpi icon={CheckCircle2} title="Confirmed" value={hasData ? String(an.kpis.confirmed) : '—'} hint={hasData ? `${an.kpis.noResponse} no response` : undefined} />
          <Kpi icon={Hourglass} title="Awaiting / Escalated" value={hasData ? `${an.kpis.awaiting} / ${an.kpis.escalated}` : '—'} hint={hasData ? 'in flight, needing a manager' : undefined} />
          <Kpi icon={Wallet} title="Confirmed Spend (₹)" value={hasData ? an.kpis.spend.toLocaleString('en-IN') : '—'} hint={hasData ? 'Standard vs agreed below' : undefined} />
        </section>

        {/* ---- Analytics ---- */}
        {hasData && <AnalyticsBar a={an} ignored={ignoredTotal} />}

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
                <p className="mt-1 max-w-xl text-sm text-stone-500">14 fictional creators covering every branch: acceptance, counters, rejection, unclear replies, exclusivity, ad rights, opt-out and silence. No real email is sent.</p>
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
              <p className="mt-1 max-w-2xl text-sm text-stone-500">Grant send and read-only access once. Choose <b>Live Gmail</b> in the Mode menu, then upload a workbook on the Upload tab. Live campaigns still need an explicit launch confirmation before any real email is sent. Use <b>Scan now</b> or turn on <b>Auto</b> in the top bar to pick up replies without waiting for the daily job.</p>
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

        {/* ---- All campaigns: history ---- */}
        {pick === 'all' && !errors && overview.length > 0 && (
          <section className={`${CARD} overflow-hidden`}>
            <div className="border-b border-stone-200/80 px-6 py-4">
              <h2 className="text-lg font-semibold">All campaigns</h2>
              <p className="text-xs text-stone-500">The {overview.length} most recent runs, live and simulated. The numbers above are combined. Click a row to open it.</p>
            </div>
            <CampaignHistory views={overview} onOpen={choose} />
          </section>
        )}

        {/* ---- Empty state ---- */}
        {!single && !errors && overview.length === 0 && (
          <section className={`${CARD} flex flex-col items-center gap-2 px-6 py-16 text-center`}>
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F0EA] text-[#1B4332]"><Leaf size={22} /></div>
            <h2 className="text-base font-semibold">No campaign yet</h2>
            <p className="max-w-md text-sm text-stone-500">Run the demo simulation or upload a campaign workbook to see negotiations, fees and the final report here.</p>
          </section>
        )}

        {/* ---- One campaign ---- */}
        {single && (
          <section className={`${CARD} overflow-hidden`}>
            <div className="flex flex-wrap items-center gap-3 border-b border-stone-200/80 px-6 py-4">
              <h2 className="text-lg font-semibold">{single.campaign_name}</h2>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${single.simulated ? 'bg-sky-50 text-sky-800 ring-sky-700/10' : 'bg-rose-50 text-rose-800 ring-rose-700/10'}`}>{single.simulated ? `SIMULATED (${single.execution_mode})` : 'LIVE'}</span>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-semibold text-stone-700 ring-1 ring-stone-300/50">{single.status}</span>
              {single.report_sent && <span className="inline-flex items-center gap-1 text-xs text-emerald-800"><CheckCircle2 size={14} /> Report sent</span>}
              <div className="ml-auto flex items-center gap-2">
                <button onClick={refresh} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100"><RefreshCw size={14} /> Refresh</button>
                {single.status === 'READY' && <button onClick={launchLive} className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold ${FOREST}`}><Play size={14} /> Launch</button>}
              </div>
            </div>

            {sla && (
              <div className="flex flex-wrap items-center gap-3 border-b border-stone-200/80 bg-stone-50/60 px-6 py-3">
                <span title="The 2-hour target covers our processing. Creator replies and manager approvals are dependencies outside our control." className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 tabular-nums ${slaTone[sla.state]}`}>
                  <Timer size={13} />SLA · {sla.headline}
                </span>
                <span className="text-xs text-stone-500">{sla.note}</span>
                <button onClick={() => setTab('audit')} className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-medium text-stone-700 ring-1 ring-stone-300/60 hover:bg-stone-100">
                  <ListChecks size={13} className="text-[#1B4332]" />{single.audit.length} audit events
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
                <CreatorTable invs={invs} selected={selected} statusClass={statusPill} onSelect={setSelected} onResolve={resolve} keyboard={tab === 'invites'} />

                <div className="rounded-xl border border-stone-200/80 bg-[#FAF9F6] p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold">Creator outreach summary</h3>
                      <p className="text-xs text-stone-500">{single.report_sent ? 'The exact one-line-per-creator report emailed to the manager.' : 'Live preview. The report is emailed only once every invitation is final; in-flight rows show their current status.'}</p>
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
                {single.outbox.map((m: any, i: number) => (
                  <details key={i} className="rounded-xl border border-stone-200/80 bg-white p-4 text-sm open:bg-stone-50/50">
                    <summary className="cursor-pointer"><b>{m.subject}</b> → {m.to} <span className="text-xs text-stone-500">({m.kind})</span></summary>
                    <pre className="mt-3 whitespace-pre-wrap font-mono text-xs leading-relaxed text-stone-700">{m.body}</pre>
                  </details>
                ))}
                {single.summary_email && <pre className="whitespace-pre-wrap rounded-xl border border-emerald-900/10 bg-[#E8F0EA] p-4 font-mono text-xs leading-relaxed text-emerald-950">{`Subject: ${single.summary_email.subject}\n\n${single.summary_email.body}`}</pre>}
              </div>
            )}

            {tab === 'audit' && (
              <ol className="space-y-1 p-6 font-mono text-xs leading-relaxed text-stone-700">
                {single.audit.map((a: any, i: number) => <li key={i}><span className="text-stone-400">{a.at.slice(11, 19)}</span> [{a.actor}] {a.invite_id ?? '-'} <span className="font-semibold text-[#1B4332]">{a.action}</span>: {a.reason}</li>)}
              </ol>
            )}
          </section>
        )}
      </main>

      {single && selInv && (
        <InviteDrawer data={single} invite={selInv} statusClass={statusPill(selInv.status)} busy={busy} onClose={() => setSelected(null)}
          onSimulate={simulate} onTimer={triggerTimer} onResolve={(d) => resolve(selInv.invite_id, d)} />
      )}
    </div>
  );
}
