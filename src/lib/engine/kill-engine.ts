/**
 * Kill criteria + absolute financial guardrails. Independent of Claude: nothing here imports the AI layer.
 */
import type { Campaign, Creator, Invitation, KillSwitch } from '../types';
import { isFinal } from './state-machine';

export type SendKind =
  | 'INVITATION' | 'REMINDER' | 'CONFIRMATION' | 'COUNTEROFFER' | 'CLARIFICATION' | 'DECLINE'
  | 'MANAGER_ESCALATION' | 'MANAGER_SUMMARY' | 'MANAGER_VALIDATION_FAILURE';

export const MANAGER_KINDS: SendKind[] = ['MANAGER_ESCALATION', 'MANAGER_SUMMARY', 'MANAGER_VALIDATION_FAILURE'];
/** Emails that legitimately close an invitation (sent while the invitation is still non-final). */
const FEE_KINDS: SendKind[] = ['INVITATION', 'CONFIRMATION', 'COUNTEROFFER'];

export interface GateInput {
  kind: SendKind;
  campaign: Campaign | null;
  invitation?: Invitation;
  creator?: Creator;
  fee?: number | null; // minor units, for fee-bearing emails
  killSwitch: KillSwitch;
  duplicate: boolean; // idempotency key already claimed
  managerApproved?: boolean;
  requiresApproval?: boolean;
}

export interface GateResult { ok: boolean; reason?: string; retryable?: boolean }

/** Pre-send safety gate (Part 10). Every outbound email must pass. */
export function checkSendGate(g: GateInput): GateResult {
  if (g.killSwitch.paused) return { ok: false, retryable: true, reason: `Global automation is paused (${g.killSwitch.reason ?? 'no reason'})` };
  if (g.duplicate) return { ok: false, reason: 'Duplicate send suppressed (idempotency key already used)' };
  if (g.campaign) {
    if (g.campaign.campaign_status === 'PAUSED') return { ok: false, retryable: true, reason: 'Campaign is paused' };
    if (g.campaign.campaign_status === 'STOPPED') return { ok: false, reason: `Campaign stopped: ${g.campaign.stop_reason ?? 'kill criteria'}` };
  }
  if (MANAGER_KINDS.includes(g.kind)) return { ok: true };
  if (!g.invitation || !g.creator) return { ok: false, reason: 'Missing invitation/creator context' };
  if (g.creator.opt_out_status) return { ok: false, reason: 'Creator has opted out; email suppressed' };
  if (isFinal(g.invitation.current_status) && g.invitation.current_status !== 'OPT_OUT') {
    // Closing emails are always sent *before* the status flips, so a final status here means a stale send.
    return { ok: false, reason: `Invitation already final (${g.invitation.current_status})` };
  }
  if (g.invitation.current_status === 'OPT_OUT') return { ok: false, reason: 'Invitation is OPT_OUT' };
  if (g.requiresApproval && !g.managerApproved) return { ok: false, reason: 'Manager approval required' };
  if (FEE_KINDS.includes(g.kind) || (g.fee !== null && g.fee !== undefined)) {
    const fee = g.fee ?? g.invitation.offered_fee;
    if (!Number.isInteger(fee) || fee <= 0) return { ok: false, reason: `Invalid fee ${fee}` };
    if (fee > g.creator.max_approved_fee) return { ok: false, reason: `Fee ${fee} exceeds max_fee ${g.creator.max_approved_fee}` };
  }
  return { ok: true };
}

/** Deterministic safety net for opt-outs that never depends on the model's output. */
const OPT_OUT_RE = /\b(unsubscribe|opt[\s-]?out|(?:do\s*not|don'?t|dont|never)\s+(?:e-?mail|contact|message|write)|stop\s+(?:e-?mailing|contacting|messaging|writing)|remove\s+me|take\s+me\s+off|no\s+more\s+e-?mails?)\b/i;
export const keywordOptOut = (text: string) => OPT_OUT_RE.test(text);

/** Backend validation of a fee about to be committed to (guardrails 1, 3, 6). */
export function validateCommitFee(fee: number | null | undefined, creator: Creator): GateResult {
  if (fee === null || fee === undefined || !Number.isInteger(fee) || fee <= 0) return { ok: false, reason: 'Fee is missing or not a positive integer' };
  if (fee > creator.max_approved_fee) return { ok: false, reason: 'Fee exceeds approved maximum' };
  return { ok: true };
}

export type CampaignKill = { kill: true; reason: string } | { kill: false };

export function checkCampaignKill(c: Campaign): CampaignKill {
  if (c.delivery_failures >= 3) return { kill: true, reason: 'Repeated email delivery failures' };
  return { kill: false };
}

export const DEFAULT_KILL_SWITCH: KillSwitch = { paused: false, by: null, reason: null, at: null };
