import { buildSummaryText } from '../engine/summary';
import { formatMajor } from '../money';
import type { CampaignState } from '../types';

const major = (n: number | null) => (n === null ? null : Number(formatMajor(n)));

/** API-facing projection: monetary values in major units, external ids first, outbox included. */
export function view(state: CampaignState) {
  const c = state.campaign;
  const creator = (id: string) => state.creators.find((x) => x.id === id)!;
  const invExt = (id: string | null) => state.invitations.find((i) => i.id === id)?.invite_external_id ?? null;
  const summaryMsg = state.messages.find((m) => m.message_reference === 'MANAGER_SUMMARY');
  return {
    campaign_id: c.id,
    campaign_name: c.campaign_name,
    product: c.product,
    status: c.campaign_status,
    execution_mode: c.execution_mode,
    simulated: c.is_simulated,
    manager_email: c.manager_email,
    stop_reason: c.stop_reason,
    counts: { total: c.total_invitations, confirmed: c.confirmed_count, declined: c.declined_count, no_response: c.no_response_count, escalated: c.escalated_count },
    total_confirmed_spend: major(c.total_confirmed_spend),
    currency: c.currency,
    report_sent: !!c.report_sent_at,
    // Additive fields (existing keys are unchanged) used by the dashboard inspector and SLA indicator.
    created_at: c.created_at,
    report_sent_at: c.report_sent_at,
    escalation_policy: c.escalation_policy,
    timing: { reminder_after_ms: c.timing.reminder_after_ms, no_response_after_reminder_ms: c.timing.no_response_after_reminder_ms },
    /** Model usage summed from trace metadata stored with each classified reply (zeros for simulated runs). */
    ai_usage: (() => {
      const u = { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost_usd: 0, calls: 0 };
      for (const a of state.audit) {
        const x = a.action === 'REPLY_CLASSIFIED' ? ((a.metadata as Record<string, unknown>).usage as Partial<typeof u> | undefined) : undefined;
        if (!x) continue;
        u.input_tokens += x.input_tokens ?? 0; u.output_tokens += x.output_tokens ?? 0; u.total_tokens += x.total_tokens ?? 0; u.cost_usd += x.cost_usd ?? 0; u.calls += x.calls ?? 0;
      }
      return u;
    })(),
    /** Emails the guardrails refused to act on in this campaign (sender was not the invited creator). */
    guardrails: { ignored_sender_mismatch: state.audit.filter((a) => a.action === 'SENDER_MISMATCH' || a.action === 'INBOUND_UNMATCHED').length },
    /** One entry per classified creator reply: the structured classifier output that fed the rules engine. */
    classifications: state.audit.filter((a) => a.action === 'REPLY_CLASSIFIED').map((a) => ({ invite_id: invExt(a.invitation_id), at: a.created_at, note: a.reason, classification: (a.metadata as Record<string, unknown>).classification ?? null })),
    summary_text: buildSummaryText(state),
    summary_email: summaryMsg ? { to: summaryMsg.recipient, subject: summaryMsg.subject, body: summaryMsg.body } : null,
    invitations: [...state.invitations].sort((a, b) => a.position - b.position).map((i) => {
      const cr = creator(i.creator_id);
      return {
        invite_id: i.invite_external_id, creator_id: cr.creator_external_id, creator_name: cr.name, creator_email: cr.email,
        status: i.current_status, standard_fee: major(cr.standard_fee), max_fee: major(cr.max_approved_fee), offered_fee: major(i.offered_fee),
        requested_fee: major(i.requested_fee), final_agreed_fee: major(i.final_agreed_fee), max_counter_used: i.max_counter_used,
        clarification_used: i.clarification_used, reminder_sent: i.reminder_sent, opted_out: cr.opt_out_status, deliverables: i.deliverables,
        post_deadline: i.posting_deadline, manager_email: i.manager_email, thread_id: i.gmail_thread_id,
      };
    }),
    outbox: state.messages.filter((m) => m.direction === 'OUTBOUND').map((m) => ({ invite_id: invExt(m.invitation_id), kind: m.message_reference, to: m.recipient, subject: m.subject, body: m.body, at: m.received_at, status: m.processing_status })),
    inbox: state.messages.filter((m) => m.direction === 'INBOUND').map((m) => ({ invite_id: invExt(m.invitation_id), from: m.sender, subject: m.subject, body: m.body, at: m.received_at, status: m.processing_status })),
    events: state.events.map((e) => ({ invite_id: invExt(e.invitation_id), type: e.event_type, from: e.previous_status, to: e.new_status, fee: major(e.extracted_fee), decision: e.decision, reason: e.reason, at: e.created_at })),
    escalations: state.escalations.map((e) => ({ id: e.id, invite_id: invExt(e.invitation_id), type: e.escalation_type, reason: e.reason, status: e.resolution_status, manager_decision: e.manager_decision, created_at: e.created_at })),
    audit: state.audit.map((a) => ({ action: a.action, actor: a.actor_type, reason: a.reason, invite_id: invExt(a.invitation_id), at: a.created_at })),
  };
}
