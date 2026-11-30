/** Pure UI helpers (no server imports) shared by the dashboard and its tests. */

export const FINAL_STATUSES = ['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED', 'OPT_OUT'];
export const isFinalStatus = (s: string) => FINAL_STATUSES.includes(s);

export type SimKind = 'accept' | 'counter_above_max' | 'exclusivity' | 'unclear' | 'opt_out';

export const SIM_BUTTONS: { kind: SimKind; label: string }[] = [
  { kind: 'accept', label: 'Simulate Acceptance' },
  { kind: 'counter_above_max', label: 'Simulate Counter Above Max' },
  { kind: 'exclusivity', label: 'Simulate Exclusivity Ask' },
  { kind: 'unclear', label: 'Simulate Unclear Reply' },
  { kind: 'opt_out', label: 'Simulate Opt-Out' },
];

/** Canned creator reply text for each simulation. `maxFee` is in major units. The reply goes through the normal engine. */
export function simReplyBody(kind: SimKind, maxFee: number): string {
  switch (kind) {
    case 'accept': return 'Yes, I accept the offer. Happy to proceed.';
    case 'counter_above_max': {
      const amount = Math.ceil((maxFee * 1.4) / 500) * 500;
      return `Thanks for reaching out. My rate for this campaign is ₹${amount.toLocaleString('en-US')}.`;
    }
    case 'exclusivity': return "I'd love to do this, but I would need exclusivity for 3 months.";
    case 'unclear': return "Sounds great, let's connect sometime!";
    case 'opt_out': return 'Please do not email me again. Unsubscribe.';
  }
}

/**
 * "Trigger Reminder / Timeout": the tick route takes a virtual clock offset. First trigger passes the reminder interval,
 * the next one passes the post-reminder window, which closes the invitation as NO RESPONSE.
 */
export function timerAdvanceMs(reminderSent: boolean, timing: { reminder_after_ms: number; no_response_after_reminder_ms: number }): number {
  return reminderSent
    ? timing.reminder_after_ms + timing.no_response_after_reminder_ms + 10_000
    : timing.reminder_after_ms + 5_000;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export const SLA_MS = 2 * 3600_000;

export interface SlaSummary {
  state: 'finished' | 'on_track' | 'at_risk' | 'breached';
  headline: string;
  note: string;
  elapsedMs: number;
}

/**
 * Elapsed / remaining view of the 2-hour processing target. The target covers OUR processing; creator replies and manager
 * approvals are dependencies outside our control, so a campaign is never described as complete while they are pending.
 */
export function slaSummary(args: { createdAt: string; nowMs: number; reportSentAt: string | null; awaitingCreators: number; pendingManager: number }): SlaSummary {
  const start = Date.parse(args.createdAt);
  // Simulated campaigns use a virtual clock for timers, so never let a finished campaign's end time run ahead of the wall clock.
  const end = args.reportSentAt ? Math.min(Date.parse(args.reportSentAt), args.nowMs) : args.nowMs;
  const elapsedMs = Math.max(0, end - start);
  if (args.reportSentAt) {
    const within = elapsedMs <= SLA_MS;
    return { state: 'finished', elapsedMs, headline: `Finished in ${formatDuration(elapsedMs)} · ${within ? 'within' : 'beyond'} 2h SLA`, note: 'Every invitation reached a final state and the summary was sent.' };
  }
  const parts: string[] = [];
  if (args.awaitingCreators > 0) parts.push(`${args.awaitingCreators} creator repl${args.awaitingCreators === 1 ? 'y' : 'ies'} pending`);
  if (args.pendingManager > 0) parts.push(`${args.pendingManager} manager decision${args.pendingManager === 1 ? '' : 's'} pending`);
  const dependency = parts.length ? `Waiting on ${parts.join(' and ')}. These are outside the 2-hour processing target.` : 'All inputs received; finalising the report.';
  const remaining = SLA_MS - elapsedMs;
  if (remaining <= 0) return { state: 'breached', elapsedMs, headline: `2h SLA passed · ${formatDuration(elapsedMs)} elapsed`, note: dependency };
  const state = remaining < SLA_MS * 0.25 ? 'at_risk' : 'on_track';
  return { state, elapsedMs, headline: `${formatDuration(elapsedMs)} elapsed · ${formatDuration(remaining)} left of 2h`, note: dependency };
}

const DECISION_EVENTS = ['CONFIRMED', 'COUNTEROFFER_SENT', 'DECLINED', 'CLARIFICATION_REQUESTED', 'ESCALATED', 'OPT_OUT', 'IGNORED', 'SEND_FAILED'];

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Pair each creator reply with the classifier output and the rules-engine decision it produced, in order. */
export function replyTurns(inviteId: string, data: any): { message: any; classification: any; note: string | null; decision: any | null }[] {
  const inbox = (data.inbox ?? []).filter((m: any) => m.invite_id === inviteId);
  const cls = (data.classifications ?? []).filter((c: any) => c.invite_id === inviteId);
  const decisions = (data.events ?? []).filter((e: any) => e.invite_id === inviteId && DECISION_EVENTS.includes(e.type));
  return inbox.map((message: any, i: number) => ({ message, classification: cls[i]?.classification ?? null, note: cls[i]?.note ?? null, decision: decisions[i] ?? null }));
}

/** Full thread for one invitation, oldest first. */
export function threadFor(inviteId: string, data: any): { direction: 'OUT' | 'IN'; kind: string; subject: string; body: string; at: string }[] {
  const out = (data.outbox ?? []).filter((m: any) => m.invite_id === inviteId).map((m: any) => ({ direction: 'OUT' as const, kind: m.kind, subject: m.subject, body: m.body, at: m.at }));
  const inn = (data.inbox ?? []).filter((m: any) => m.invite_id === inviteId).map((m: any) => ({ direction: 'IN' as const, kind: 'CREATOR_REPLY', subject: m.subject, body: m.body, at: m.at }));
  // Oldest first. On equal timestamps a creator's reply precedes the copilot response it triggered.
  return [...out, ...inn].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.direction === b.direction ? 0 : a.direction === 'IN' ? -1 : 1));
}
