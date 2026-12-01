'use client';

import { Bot, PiggyBank, ShieldCheck, Wallet } from 'lucide-react';
import { formatCost, rupees, type Analytics } from '@/lib/dashboard-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
const CARD = 'rounded-2xl border border-stone-200/80 bg-white shadow-sm';

function Mini({ icon: Icon, title, value, sub, children }: { icon: any; title: string; value: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className={`${CARD} p-4`}>
      <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-stone-500"><Icon size={14} className="text-[#1B4332]" />{title}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-[#1C1917]">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-stone-500">{sub}</div>}
      {children}
    </div>
  );
}

const SEGMENTS: { key: 'confirmed' | 'negotiating' | 'escalated' | 'declined' | 'noResponse'; label: string; bar: string; dot: string }[] = [
  { key: 'confirmed', label: 'Confirmed', bar: 'bg-emerald-600', dot: 'bg-emerald-600' },
  { key: 'negotiating', label: 'Negotiating', bar: 'bg-sky-500', dot: 'bg-sky-500' },
  { key: 'escalated', label: 'Escalated', bar: 'bg-amber-400', dot: 'bg-amber-400' },
  { key: 'declined', label: 'Declined', bar: 'bg-rose-400', dot: 'bg-rose-400' },
  { key: 'noResponse', label: 'No response', bar: 'bg-slate-400', dot: 'bg-slate-400' },
];

/** Compact analytics: budget vs ceiling, savings, model usage, ignored-email guardrail and an outcome mix bar. */
export default function AnalyticsBar({ a, ignored }: { a: Analytics; ignored: number }) {
  const { budget, mix, ai } = a;
  return (
    <section aria-label="Analytics" className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Mini icon={Wallet} title="Budget committed" value={rupees(budget.committed)} sub={`of ${rupees(budget.ceiling)} ceiling`}>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-stone-100" role="progressbar" aria-valuenow={budget.pct} aria-valuemin={0} aria-valuemax={100} aria-label="Budget committed against ceiling">
            <div className="h-full rounded-full bg-[#1B4332] transition-all" style={{ width: `${budget.pct}%` }} />
          </div>
        </Mini>
        <Mini icon={PiggyBank} title="Saved below max fee" value={rupees(budget.saved)} sub={budget.deals === 0 ? 'No confirmed deals yet' : `across ${budget.deals} confirmed deal${budget.deals === 1 ? '' : 's'}`} />
        <Mini icon={Bot} title="AI tokens and cost" value={ai.tokens.toLocaleString('en-US')} sub={ai.calls === 0 ? 'No model calls yet' : `Est. ${formatCost(ai.costUsd)} · ${ai.calls} model call${ai.calls === 1 ? '' : 's'}`} />
        <Mini icon={ShieldCheck} title="Non-Excel emails ignored" value={String(ignored)} sub="Only senders on the roster are read" />
      </div>

      <div className={`${CARD} p-4`}>
        <div className="flex items-center justify-between text-xs font-medium uppercase tracking-wide text-stone-500">
          <span>Outcome mix</span><span className="tabular-nums normal-case">{mix.total} invitation{mix.total === 1 ? '' : 's'}</span>
        </div>
        <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-stone-100" role="img" aria-label="Outcome mix">
          {mix.total > 0 && SEGMENTS.map((s) => mix[s.key] > 0 && <div key={s.key} className={s.bar} style={{ width: `${(mix[s.key] / mix.total) * 100}%` }} title={`${s.label} ${mix[s.key]}`} />)}
        </div>
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-stone-600">
          {SEGMENTS.map((s) => (
            <li key={s.key} className="inline-flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${s.dot}`} />{s.label} <b className="tabular-nums text-stone-800">{mix[s.key]}</b></li>
          ))}
        </ul>
      </div>
    </section>
  );
}
