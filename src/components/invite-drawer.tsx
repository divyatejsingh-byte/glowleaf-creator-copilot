'use client';

import { ArrowDownLeft, ArrowUpRight, Bot, Cog, Clock, FlaskConical, ShieldCheck, X } from 'lucide-react';
import { useEffect } from 'react';
import { SIM_BUTTONS, isFinalStatus, replyTurns, threadFor, type SimKind } from '@/lib/ui-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
const money = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN')}`);
const label = (s: string) => s.replace(/_/g, ' ');

export interface DrawerProps {
  data: any;
  invite: any;
  statusClass: string;
  busy: boolean;
  onClose: () => void;
  onSimulate: (kind: SimKind) => void;
  onTimer: () => void;
  onResolve: (decision: 'APPROVE' | 'REJECT' | 'HANDLE_MANUALLY') => void;
}

/** Slide-over inspector for one invitation: thread, classifier output vs rule decision, simulators, manager resolution. */
export default function InviteDrawer({ data, invite, statusClass, busy, onClose, onSimulate, onTimer, onResolve }: DrawerProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const thread = threadFor(invite.invite_id, data);
  const turns = replyTurns(invite.invite_id, data);
  const simulated = !!data.simulated;
  const final = isFinalStatus(invite.status);
  const pendingEscalation = invite.status === 'ESCALATION_PENDING';
  const escalated = invite.status === 'ESCALATED';
  const canSimulate = simulated && !final && !pendingEscalation;
  const canTimer = simulated && !final && !pendingEscalation;
  const optOutOnly = simulated && pendingEscalation; // a paused escalation holds replies, but an opt-out still applies

  return (
    <div className="fixed inset-0 z-30 flex justify-end" role="presentation">
      <div className="absolute inset-0 bg-stone-900/30" onClick={onClose} aria-hidden />
      <aside role="dialog" aria-modal="true" aria-label={`Invitation inspector ${invite.invite_id}`} className="relative flex h-full w-full max-w-3xl flex-col overflow-hidden bg-[#FAF9F6] shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-stone-200/80 bg-white px-6 py-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm text-stone-500">{invite.invite_id}</span>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${statusClass}`}>{label(invite.status)}</span>
              {simulated && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-800 ring-1 ring-sky-700/10">SIMULATED</span>}
            </div>
            <h2 className="mt-1 truncate text-lg font-semibold text-[#1C1917]">{invite.creator_name}</h2>
            <p className="mt-1 text-xs text-stone-500 tabular-nums">Standard {money(invite.standard_fee)} · Max {money(invite.max_fee)} · Offered {money(invite.offered_fee)} · Agreed {money(invite.final_agreed_fee)}</p>
          </div>
          <button onClick={onClose} aria-label="Close inspector" className="rounded-lg p-2 text-stone-500 hover:bg-stone-100"><X size={18} /></button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-6">
          {/* ---- Manager resolution ---- */}
          {(pendingEscalation || escalated) && (
            <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-900"><ShieldCheck size={16} /> Manager resolution</h3>
              <p className="mt-1 text-xs text-amber-900/80">
                {pendingEscalation
                  ? 'This invitation is paused. The copilot will not accept or reject special terms on its own.'
                  : 'This invitation is already reported as ESCALATED (final). A decision is recorded for the manager but the reported outcome does not change.'}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button disabled={busy} onClick={() => onResolve('APPROVE')} className="rounded-lg bg-[#1B4332] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#14352a] disabled:opacity-50">Approve Terms</button>
                <button disabled={busy} onClick={() => onResolve('REJECT')} className="rounded-lg border border-rose-300 bg-white px-3.5 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">Reject &amp; Decline</button>
                {pendingEscalation && <button disabled={busy} onClick={() => onResolve('HANDLE_MANUALLY')} className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50">Handle manually</button>}
              </div>
            </section>
          )}

          {/* ---- Simulators ---- */}
          {(canSimulate || optOutOnly) && (
            <section className="rounded-2xl border border-stone-200/80 bg-white p-5">
              <h3 className="flex items-center gap-2 text-sm font-semibold"><FlaskConical size={16} className="text-[#1B4332]" /> Reply simulator</h3>
              <p className="mt-1 text-xs text-stone-500">Sends a realistic creator reply through the real negotiation engine. The table and summary update immediately. No email is sent.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {SIM_BUTTONS.filter((b) => canSimulate || b.kind === 'opt_out').map((b) => (
                  <button key={b.kind} disabled={busy} onClick={() => onSimulate(b.kind)} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 transition hover:border-[#1B4332] hover:bg-[#E8F0EA] disabled:opacity-50">{b.label}</button>
                ))}
                {canTimer && (
                  <button disabled={busy} onClick={onTimer} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50">
                    <Clock size={13} /> Trigger Reminder / Timeout
                  </button>
                )}
              </div>
              {canTimer && <p className="mt-2 text-[11px] text-stone-500">The timer trigger advances a virtual clock for every waiting creator in this campaign: first a reminder, then NO RESPONSE.</p>}
            </section>
          )}
          {!simulated && !final && <p className="rounded-xl bg-stone-100 px-4 py-3 text-xs text-stone-600">Reply simulation is available for simulated and evaluation campaigns only. Live replies arrive from Gmail.</p>}

          {/* ---- Classifier vs rules engine ---- */}
          <section>
            <h3 className="text-sm font-semibold">Classifier output vs. rule decision</h3>
            <p className="mt-0.5 text-xs text-stone-500">Left: the structured JSON the classifier returned for each reply (Gemini in live mode; a deterministic stand-in in simulated modes). Right: what the deterministic rules engine decided.</p>
            {turns.length === 0 && <p className="mt-3 rounded-xl border border-dashed border-stone-300 bg-white px-4 py-6 text-center text-sm text-stone-500">No creator reply yet. Use a simulator above or wait for a real reply.</p>}
            <div className="mt-3 space-y-4">
              {turns.map((t, i) => {
                const c = t.classification;
                const json = c ? { intent: c.intent, requested_fee: c.requested_fee, accepted_fee: c.accepted_fee, explicit_acceptance: c.explicit_acceptance, confidence: c.confidence, special_requests: c.special_requests, opt_out_detected: c.opt_out_detected, evidence_spans: c.evidence_spans } : null;
                return (
                  <div key={i} className="rounded-2xl border border-stone-200/80 bg-white p-4">
                    <p className="mb-3 truncate text-xs text-stone-500">Reply {i + 1}: “{String(t.message.body).replace(/\s+/g, ' ').slice(0, 110)}”</p>
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="rounded-xl bg-stone-50 p-3">
                        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-stone-700"><Bot size={13} /> Classification</div>
                        <pre className="max-h-56 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-stone-700">{json ? JSON.stringify(json, null, 2) : 'No valid classification (invalid output is escalated, never guessed).'}</pre>
                      </div>
                      <div className="rounded-xl bg-[#E8F0EA]/60 p-3">
                        <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-emerald-900"><Cog size={13} /> Rules engine decision</div>
                        {t.decision ? (
                          <dl className="space-y-1 text-xs text-emerald-950">
                            <div><dt className="inline font-semibold">Decision: </dt><dd className="inline">{t.decision.decision}</dd></div>
                            <div><dt className="inline font-semibold">Transition: </dt><dd className="inline">{t.decision.from ? label(t.decision.from) : '—'} → {t.decision.to ? label(t.decision.to) : '—'}</dd></div>
                            <div><dt className="inline font-semibold">Fee: </dt><dd className="inline tabular-nums">{money(t.decision.fee)}</dd></div>
                            <div><dt className="inline font-semibold">Reason: </dt><dd className="inline">{t.decision.reason}</dd></div>
                          </dl>
                        ) : <p className="text-xs text-emerald-900/70">No decision recorded yet.</p>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* ---- Message thread ---- */}
          <section>
            <h3 className="text-sm font-semibold">Message thread</h3>
            <div className="mt-3 space-y-3">
              {thread.length === 0 && <p className="text-sm text-stone-500">No messages yet.</p>}
              {thread.map((m, i) => (
                <div key={i} className={`rounded-2xl border p-4 ${m.direction === 'OUT' ? 'border-stone-200/80 bg-white' : 'border-emerald-900/10 bg-[#E8F0EA]/50'}`}>
                  <div className="mb-1 flex items-center gap-2 text-xs text-stone-500">
                    {m.direction === 'OUT' ? <ArrowUpRight size={13} /> : <ArrowDownLeft size={13} />}
                    <span className="font-semibold text-stone-700">{m.direction === 'OUT' ? 'Copilot → creator' : 'Creator → copilot'}</span>
                    <span>· {label(m.kind)}</span>
                  </div>
                  <div className="text-sm font-semibold text-[#1C1917]">{m.subject}</div>
                  <pre className="mt-2 whitespace-pre-wrap font-sans text-sm leading-relaxed text-stone-700">{m.body}</pre>
                </div>
              ))}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
