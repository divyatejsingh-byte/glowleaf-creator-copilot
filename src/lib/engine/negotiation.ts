/**
 * Deterministic negotiation engine. The AI only supplies a validated Classification;
 * every financial / status decision is made here.
 */
import type { Classification } from '../ai/schema';
import { toMinor } from '../money';
import type { Creator, Invitation, InvitationStatus } from '../types';
import { isFinal } from './state-machine';

export type CreatorEmailKind = 'CONFIRMATION' | 'COUNTEROFFER' | 'CLARIFICATION' | 'DECLINE';

export type Action =
  | { type: 'SEND_CREATOR'; kind: CreatorEmailKind; fee?: number }
  | { type: 'ESCALATE'; escalationType: string; reason: string }
  | { type: 'SET_OPT_OUT' };

export interface Decision {
  noop: boolean;
  newStatus: InvitationStatus;
  patch: Partial<Pick<Invitation, 'offered_fee' | 'requested_fee' | 'final_agreed_fee' | 'max_counter_used' | 'clarification_used'>>;
  actions: Action[];
  eventType: string;
  decision: string;
  reason: string;
  extractedFee: number | null;
}

export const CONFIDENCE = { normal: 90, clarify: 70 } as const;

const SPECIAL_INTENTS = ['EXCLUSIVITY_REQUEST', 'AD_USAGE_REQUEST', 'OTHER_SPECIAL_REQUEST'];

export function decide(inv: Invitation, creator: Creator, cls: Classification | null): Decision {
  const status = inv.current_status;
  const base = (d: Partial<Decision> & Pick<Decision, 'newStatus' | 'eventType' | 'decision' | 'reason'>): Decision => ({
    noop: false, patch: {}, actions: [], extractedFee: null, ...d,
  });
  const noop = (reason: string): Decision => base({ noop: true, newStatus: status, eventType: 'IGNORED', decision: 'NOOP', reason });

  if (isFinal(status)) return noop(`Invitation already final (${status}); reply ignored`);

  const escalate = (type: string, reason: string, fee: number | null = null): Decision =>
    base({
      newStatus: 'ESCALATION_PENDING', eventType: 'ESCALATED', decision: 'ESCALATE', reason, extractedFee: fee,
      actions: [{ type: 'ESCALATE', escalationType: type, reason }],
    });

  // Safety: invalid / missing AI output -> pause and escalate (the keyword opt-out net is applied by the caller).
  if (!cls) return status === 'ESCALATION_PENDING' ? noop('Awaiting manager; unparsable reply recorded') : escalate('INVALID_AI_OUTPUT', 'Reply could not be classified reliably after retries');

  // Opt-out overrides everything, regardless of confidence.
  if (cls.opt_out_detected || cls.intent === 'OPT_OUT') {
    return base({ newStatus: 'OPT_OUT', eventType: 'OPT_OUT', decision: 'OPT_OUT', reason: 'Creator asked not to be contacted again', actions: [{ type: 'SET_OPT_OUT' }] });
  }

  if (status === 'ESCALATION_PENDING') return noop('Invitation paused pending manager decision; reply recorded only');

  // Special contractual requests -> manager, independent of confidence.
  if (SPECIAL_INTENTS.includes(cls.intent) || cls.special_requests.length > 0) {
    const type = cls.intent === 'EXCLUSIVITY_REQUEST' ? 'EXCLUSIVITY' : cls.intent === 'AD_USAGE_REQUEST' ? 'PAID_AD_USAGE' : 'SPECIAL_REQUEST';
    const detail = cls.special_requests.length ? cls.special_requests.join('; ') : cls.explanation;
    return escalate(type, `Special request needs manager approval: ${detail}`);
  }

  const clarifyOrDecline = (why: string): Decision =>
    inv.clarification_used
      ? base({ newStatus: 'DECLINED', eventType: 'DECLINED', decision: 'DECLINE_AFTER_UNCLEAR', reason: `${why}; clarification already used`, actions: [{ type: 'SEND_CREATOR', kind: 'DECLINE' }] })
      : base({ newStatus: 'AWAITING_CLARIFICATION', eventType: 'CLARIFICATION_REQUESTED', decision: 'ASK_CLARIFICATION', reason: why, patch: { clarification_used: true }, actions: [{ type: 'SEND_CREATOR', kind: 'CLARIFICATION' }] });

  if (cls.confidence < CONFIDENCE.clarify) return escalate('LOW_CONFIDENCE', `Classifier confidence ${cls.confidence} below ${CONFIDENCE.clarify}`);
  if (cls.confidence < CONFIDENCE.normal) {
    // An UNCLEAR reply the model is reasonably sure about follows the 6.6 rule (clarify once, then decline).
    return inv.clarification_used && cls.intent !== 'UNCLEAR'
      ? escalate('LOW_CONFIDENCE', `Confidence ${cls.confidence} in 70-89 band and clarification already used`)
      : clarifyOrDecline(`Confidence ${cls.confidence} in 70-89 band`);
  }

  const confirm = (fee: number, why: string): Decision => {
    return base({
      newStatus: 'CONFIRMED', eventType: 'CONFIRMED', decision: 'CONFIRM', reason: why, extractedFee: fee,
      patch: { final_agreed_fee: fee, offered_fee: fee, requested_fee: fee === inv.offered_fee ? inv.requested_fee : fee },
      actions: [{ type: 'SEND_CREATOR', kind: 'CONFIRMATION', fee }],
    });
  };

  const proposal = (fee: number): Decision => {
    if (!Number.isInteger(fee) || fee <= 0) return clarifyOrDecline('Fee in reply is not a valid positive amount');
    if (fee <= creator.max_approved_fee) {
      return confirm(fee, fee < creator.standard_fee ? 'Creator proposed a fee below standard; locked in' : fee === inv.offered_fee ? 'Creator accepted the offered fee' : 'Counteroffer within approved budget; accepted');
    }
    if (inv.max_counter_used) {
      return base({ newStatus: 'DECLINED', eventType: 'DECLINED', decision: 'DECLINE_ABOVE_MAX', reason: 'Creator still above max_fee after the single allowed counteroffer', extractedFee: fee, patch: { requested_fee: fee }, actions: [{ type: 'SEND_CREATOR', kind: 'DECLINE' }] });
    }
    return base({
      newStatus: 'NEGOTIATING', eventType: 'COUNTEROFFER_SENT', decision: 'COUNTER_AT_MAX', reason: 'Request above max_fee; single counteroffer at max_fee', extractedFee: fee,
      patch: { requested_fee: fee, offered_fee: creator.max_approved_fee, max_counter_used: true },
      actions: [{ type: 'SEND_CREATOR', kind: 'COUNTEROFFER', fee: creator.max_approved_fee }],
    });
  };

  switch (cls.intent) {
    case 'DECLINE':
      return base({ newStatus: 'DECLINED', eventType: 'DECLINED', decision: 'DECLINE', reason: 'Creator declined', actions: [{ type: 'SEND_CREATOR', kind: 'DECLINE' }] });
    case 'ACCEPTANCE': {
      if (!cls.explicit_acceptance) return clarifyOrDecline('Acceptance was not explicit');
      if (cls.currency && cls.currency.toUpperCase() !== 'INR' && cls.accepted_fee !== null) return clarifyOrDecline('Currency mismatch');
      const f = cls.accepted_fee === null ? null : toMinor(cls.accepted_fee);
      if (f === null || f === inv.offered_fee) return confirm(inv.offered_fee, 'Explicit acceptance of the currently offered fee');
      return proposal(f); // accepted a *different* number: treat strictly as a numeric proposal
    }
    case 'COUNTEROFFER': {
      if (cls.requested_fee === null) return clarifyOrDecline('Counteroffer without a specific amount');
      if (cls.currency && cls.currency.toUpperCase() !== 'INR') return clarifyOrDecline('Currency mismatch');
      return proposal(toMinor(cls.requested_fee));
    }
    case 'UNCLEAR':
    default:
      return clarifyOrDecline('Reply is unclear');
  }
}

/** Escalation manager resolution -> decision. */
export type ManagerDecision = 'APPROVE' | 'REJECT' | 'HANDLE_MANUALLY' | 'RESUME';
export function resolveEscalationDecision(inv: Invitation, creator: Creator, d: ManagerDecision): Decision {
  const mk = (p: Partial<Decision> & Pick<Decision, 'newStatus' | 'decision' | 'reason'>): Decision => ({ noop: false, patch: {}, actions: [], eventType: 'MANAGER_RESOLUTION', extractedFee: null, ...p });
  switch (d) {
    case 'APPROVE': {
      const fee = inv.offered_fee;
      return mk({ newStatus: 'CONFIRMED', decision: 'MANAGER_APPROVED', reason: 'Manager approved the special terms at the current offered fee', extractedFee: fee, patch: { final_agreed_fee: fee }, actions: [{ type: 'SEND_CREATOR', kind: 'CONFIRMATION', fee }] });
    }
    case 'REJECT':
      return mk({ newStatus: 'DECLINED', decision: 'MANAGER_REJECTED', reason: 'Manager rejected the special terms', actions: [{ type: 'SEND_CREATOR', kind: 'DECLINE' }] });
    case 'RESUME':
      return mk({ newStatus: 'AWAITING_REPLY', decision: 'MANAGER_RESUME', reason: 'Manager resumed automated negotiation on the original terms' });
    case 'HANDLE_MANUALLY':
    default:
      return mk({ newStatus: 'ESCALATED', decision: 'MANAGER_TOOK_OVER', reason: 'Manager will handle this creator manually' });
  }
}
