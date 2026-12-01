/** Pure helpers for the creator table, analytics bar and campaign overview. No server imports; shared with tests. */

/* eslint-disable @typescript-eslint/no-explicit-any */
export const rupees = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN')}`);

export type FilterKey = 'all' | 'confirmed' | 'negotiating' | 'escalated' | 'closed';
export const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'negotiating', label: 'Negotiating' },
  { key: 'escalated', label: 'Escalated' },
  { key: 'closed', label: 'Closed' },
];

/** Which filter chip an invitation status belongs to. "Negotiating" means still in flight. */
export function groupOf(status: string): Exclude<FilterKey, 'all'> {
  if (status === 'CONFIRMED') return 'confirmed';
  if (status === 'ESCALATED' || status === 'ESCALATION_PENDING') return 'escalated';
  if (status === 'DECLINED' || status === 'OPT_OUT' || status === 'NO_RESPONSE') return 'closed';
  return 'negotiating';
}

/** One plain-English line describing where a creator stands. Uses only fields already in the campaign view. */
export function creatorSummary(i: any): string {
  const std = i.standard_fee, max = i.max_fee, agreed = i.final_agreed_fee, asked = i.requested_fee;
  switch (i.status) {
    case 'CONFIRMED':
      if (i.max_counter_used) return `Accepted the ${rupees(agreed)} counter → deal locked`;
      if (asked && asked > std && asked <= max) return `Asked ${rupees(asked)} within ${rupees(max)} ceiling → accepted`;
      if (agreed !== null && agreed !== undefined && std && agreed < std) return `Offered ${rupees(agreed)}, below the standard fee → locked in`;
      return `Said yes to ${rupees(agreed)} → deal locked at the offered fee`;
    case 'NEGOTIATING':
      return asked ? `Asked ${rupees(asked)}, above the ${rupees(max)} ceiling → countered once at ${rupees(max)}` : `Counter of ${rupees(i.offered_fee)} sent, waiting for a reply`;
    case 'AWAITING_CLARIFICATION': return 'Reply was unclear → asked once for a clear yes or a fee';
    case 'REMINDER_SENT': return 'No reply yet → one reminder sent';
    case 'ESCALATION_PENDING': return 'Asked for terms outside the brief → waiting for the manager';
    case 'ESCALATED': return 'Asked for terms outside the brief → handed to the manager';
    case 'DECLINED':
      if (i.max_counter_used) return `Turned down the ${rupees(max)} counter → closed`;
      if (i.clarification_used) return 'Still unclear after one question → closed';
      return 'Declined the invitation → closed';
    case 'NO_RESPONSE': return 'No reply after one reminder → closed';
    case 'OPT_OUT': return 'Asked not to be emailed again → never contacted again';
    default: return `Invitation sent at ${rupees(i.offered_fee)} → waiting for a reply`;
  }
}

/** Status chip + free-text search over name, invite id, email, status and the summary line. */
export function filterInvites(invs: any[], filter: FilterKey, query: string): any[] {
  const q = query.trim().toLowerCase();
  return invs.filter((i) => {
    if (filter !== 'all' && groupOf(i.status) !== filter) return false;
    if (!q) return true;
    const hay = `${i.creator_name} ${i.invite_id} ${i.creator_email} ${String(i.status).replace(/_/g, ' ')} ${creatorSummary(i)}`.toLowerCase();
    return hay.includes(q);
  });
}

export const countByFilter = (invs: any[]): Record<FilterKey, number> => {
  const c: Record<FilterKey, number> = { all: invs.length, confirmed: 0, negotiating: 0, escalated: 0, closed: 0 };
  for (const i of invs) c[groupOf(i.status)]++;
  return c;
};

/** Up/down selection that stops at the ends. With nothing selected, down picks the first and up picks the last. */
export function moveSelection(ids: string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at === -1) return delta > 0 ? ids[0] : ids[ids.length - 1];
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))];
}

export interface Analytics {
  campaigns: number;
  kpis: { total: number; confirmed: number; declined: number; noResponse: number; awaiting: number; escalated: number; spend: number };
  budget: { committed: number; ceiling: number; pct: number; saved: number; deals: number };
  mix: { confirmed: number; negotiating: number; escalated: number; declined: number; noResponse: number; total: number };
  ai: { tokens: number; costUsd: number; calls: number };
  ignoredMismatch: number;
}

/** Aggregates one or many campaign views. Fees are in major units, as returned by the API. */
export function computeAnalytics(views: any[]): Analytics {
  const a: Analytics = {
    campaigns: views.length,
    kpis: { total: 0, confirmed: 0, declined: 0, noResponse: 0, awaiting: 0, escalated: 0, spend: 0 },
    budget: { committed: 0, ceiling: 0, pct: 0, saved: 0, deals: 0 },
    mix: { confirmed: 0, negotiating: 0, escalated: 0, declined: 0, noResponse: 0, total: 0 },
    ai: { tokens: 0, costUsd: 0, calls: 0 },
    ignoredMismatch: 0,
  };
  for (const v of views) {
    a.kpis.spend += Number(v.total_confirmed_spend ?? 0);
    a.ai.tokens += v.ai_usage?.total_tokens ?? 0;
    a.ai.costUsd += v.ai_usage?.cost_usd ?? 0;
    a.ai.calls += v.ai_usage?.calls ?? 0;
    a.ignoredMismatch += v.guardrails?.ignored_sender_mismatch ?? 0;
    for (const i of v.invitations ?? []) {
      a.kpis.total++;
      a.budget.ceiling += Number(i.max_fee ?? 0);
      a.mix.total++;
      switch (i.status) {
        case 'CONFIRMED':
          a.kpis.confirmed++; a.mix.confirmed++; a.budget.deals++;
          a.budget.committed += Number(i.final_agreed_fee ?? 0);
          a.budget.saved += Math.max(0, Number(i.max_fee ?? 0) - Number(i.final_agreed_fee ?? 0));
          break;
        case 'ESCALATED': case 'ESCALATION_PENDING': a.kpis.escalated++; a.mix.escalated++; break;
        case 'DECLINED': case 'OPT_OUT': a.kpis.declined++; a.mix.declined++; break;
        case 'NO_RESPONSE': a.kpis.noResponse++; a.mix.noResponse++; break;
        default: a.kpis.awaiting++; a.mix.negotiating++;
      }
    }
  }
  a.budget.pct = a.budget.ceiling > 0 ? Math.min(100, Math.round((a.budget.committed / a.budget.ceiling) * 100)) : 0;
  return a;
}

export const formatCost = (usd: number) => (usd <= 0 ? '$0.00' : usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`);

export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
