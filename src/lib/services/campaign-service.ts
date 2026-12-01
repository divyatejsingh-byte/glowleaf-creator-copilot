/**
 * Orchestration layer. AI + email are injected adapters; all business decisions come from the
 * deterministic engine (negotiation.ts) and the safety gate (kill-engine.ts).
 */
import { randomUUID } from 'node:crypto';
import { makeClassifier, makeDrafter, type Classifier, type Drafter } from '../ai/classifier';
import { ClassificationSchema, type Classification } from '../ai/schema';
import { makeEmailAdapter, type EmailAdapter } from '../adapters/email';
import { stripQuoted } from '../adapters/email/gmail';
import { config, defaultTiming } from '../config';
import { checkCampaignKill, checkSendGate, DEFAULT_KILL_SWITCH, keywordOptOut, validateCommitFee, type SendKind } from '../engine/kill-engine';
import { decide, resolveEscalationDecision, type Action, type Decision, type ManagerDecision } from '../engine/negotiation';
import { assertTransition, isFinal } from '../engine/state-machine';
import { buildSummaryText, recount } from '../engine/summary';
import { DeliveryUncertainError } from '../adapters/email/errors';
import { templates } from '../engine/templates';
import { formatMajor, toMinor } from '../money';
import { storeFor, type Store } from '../store';
import { takeUsage } from '../observability/langfuse';
import type { AuditLog, EscalationPolicy, Campaign, CampaignState, Creator, EmailMessage, ExecutionMode, Invitation, InvitationStatus, KillSwitch, TimingConfig } from '../types';
import { fromJson, type RawInput } from '../engine/parse-input';
import { isEmail, validateInput, type ValidationResult } from '../engine/validation';
import { canonicalizeRow } from '../engine/parse-input';

const nowIso = (d: Date) => d.toISOString();
const AWAITING: InvitationStatus[] = ['INVITED', 'AWAITING_REPLY', 'NEGOTIATING', 'AWAITING_FEE_CONFIRMATION', 'AWAITING_CLARIFICATION', 'REMINDER_SENT'];

// ---- per-campaign serialisation (single-instance safety; DB idempotency keys cover the rest) ----
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  locks.set(id, run);
  try { return await run; } finally { if (locks.get(id) === run) locks.delete(id); }
}

export interface InboundInput {
  invite_id?: string;
  thread_id?: string;
  from?: string;
  subject?: string;
  body: string;
  message_id?: string;
  received_at?: string;
  /** Evaluation fixtures only: a pre-baked classification (Zod-validated, then run through the SAME engine). */
  classification?: unknown;
}

export interface Deps { store: Store; email: EmailAdapter; classifier: Classifier; drafter: Drafter | null }

export function depsFor(mode: ExecutionMode, over: Partial<Deps> = {}): Deps {
  return { store: storeFor(mode), email: makeEmailAdapter(mode), classifier: makeClassifier(mode), drafter: makeDrafter(mode), ...over };
}

export class CampaignService {
  constructor(private d: Deps) {}

  // ================= creation / validation =================
  async createCampaign(raw: RawInput, opts: { mode: ExecutionMode; timing?: Partial<TimingConfig>; runKey?: string | null; now?: Date; escalationPolicy?: EscalationPolicy; summaryFormat?: string | null }) {
    const now = opts.now ?? new Date();
    if (opts.runKey) {
      const existing = await this.d.store.findByRunKey(opts.runKey);
      if (existing) return { campaign: existing, validation: null as ValidationResult | null, reused: true };
    }
    const validation = validateInput(raw, now);
    const mode = opts.mode;
    const simulated = mode !== 'live';
    const timing = { ...defaultTiming(), ...stripUndef(opts.timing ?? {}) };
    const id = randomUUID();
    const base: Campaign = {
      id, campaign_name: validation.campaign_name ?? 'Unvalidated upload', product: validation.product ?? '',
      campaign_status: validation.ok ? 'READY' : 'VALIDATION_FAILED', execution_mode: mode, is_simulated: simulated,
      manager_email: validation.manager_email, total_invitations: 0, confirmed_count: 0, declined_count: 0, no_response_count: 0,
      escalated_count: 0, total_confirmed_spend: 0, timing, currency: config.currency(), delivery_failures: 0,
      escalation_policy: opts.escalationPolicy ?? config.escalationPolicy(), summary_format: opts.summaryFormat ?? null,
      run_key: opts.runKey ?? null, report_sent_at: null, stop_reason: null, created_at: nowIso(now), updated_at: nowIso(now),
    };
    const state: CampaignState = { campaign: base, creators: [], invitations: [], messages: [], events: [], escalations: [], audit: [] };

    if (!validation.ok) {
      this.audit(state, 'VALIDATION_FAILED', 'SYSTEM', `${validation.errors.length} fatal validation error(s); no creator contacted`, {
        errors: validation.errors, warnings: validation.warnings, preserved_input: preserveInput(raw),
      }, null, now);
      // Notify the manager (if any valid manager email exists in the upload) - never contacts creators.
      const mgr = findManagerEmail(raw);
      if (mgr) {
        state.campaign.manager_email = mgr;
        const t = templates.validationFailure(validation.errors.map((e) => `${e.sheet ?? 'File'}${e.row ? ` row ${e.row}` : ''}: ${e.message}`));
        await this.trySend(state, { kind: 'MANAGER_VALIDATION_FAILURE', to: mgr, ...t, key: 'VALIDATION_FAILURE', now });
      }
      await this.d.store.saveCampaign(state);
      return { campaign: state, validation, reused: false };
    }

    const creatorByExt = new Map<string, Creator>();
    for (const c of validation.creators) {
      const cr: Creator = { id: randomUUID(), campaign_id: id, creator_external_id: c.creator_external_id, name: c.name, email: c.email, niche: c.niche, standard_fee: c.standard_fee, max_approved_fee: c.max_approved_fee, opt_out_status: false, created_at: nowIso(now), updated_at: nowIso(now) };
      creatorByExt.set(c.creator_external_id, cr);
      state.creators.push(cr);
    }
    for (const v of validation.invitations) {
      const cr = creatorByExt.get(v.creator_external_id)!;
      state.invitations.push({
        id: randomUUID(), invite_external_id: v.invite_external_id, campaign_id: id, creator_id: cr.id, deliverables: v.deliverables,
        posting_deadline: v.posting_deadline, offered_fee: cr.standard_fee, requested_fee: null, final_agreed_fee: null, current_status: 'READY',
        max_counter_used: false, clarification_used: false, reminder_sent: false, manager_email: v.manager_email, gmail_thread_id: null,
        position: v.position, invited_at: null, last_outbound_at: null, reminder_sent_at: null, created_at: nowIso(now), updated_at: nowIso(now),
      });
    }
    recount(state);
    this.audit(state, 'CAMPAIGN_CREATED', 'SYSTEM', `Validated ${state.invitations.length} invitations (${validation.warnings.length} warnings)`, { warnings: validation.warnings, mode }, null, now);
    await this.d.store.saveCampaign(state);
    return { campaign: state, validation, reused: false };
  }

  // ================= launch =================
  /** Live campaigns require explicit `confirmLive: true`; nothing real is sent by default. */
  async launch(campaignId: string, opts: { confirmLive?: boolean; now?: Date } = {}) {
    return withLock(campaignId, async () => {
      const now = opts.now ?? new Date();
      const state = await this.mustLoad(campaignId);
      const c = state.campaign;
      if (c.execution_mode === 'live' && opts.confirmLive !== true) throw new HttpError(409, 'Live launch requires explicit confirmation (confirm_live=true)');
      if (c.campaign_status === 'VALIDATION_FAILED') throw new HttpError(422, 'Campaign failed validation; fix and re-upload');
      if (c.campaign_status === 'COMPLETED') return state;
      if (c.campaign_status === 'READY') c.campaign_status = 'RUNNING';
      this.audit(state, 'CAMPAIGN_LAUNCHED', 'MANAGER', `Launched in ${c.execution_mode} mode`, {}, null, now);

      for (const inv of [...state.invitations].sort((a, b) => a.position - b.position)) {
        if (inv.current_status !== 'READY') continue;
        const creator = this.creatorOf(state, inv);
        const ctx = { campaign: c, creator, invitation: inv };
        const t = templates.invitation(ctx);
        await this.reconcile(state, now);
        const ok = (await this.trySend(state, { kind: 'INVITATION', inv, creator, to: creator.email, ...t, fee: inv.offered_fee, key: `INV:${inv.id}:INVITATION`, now })).ok;
        if (ok) {
          this.setStatus(state, inv, 'INVITED', 'INVITATION_SENT', 'SENT', 'Invitation sent', null, now);
          this.setStatus(state, inv, 'AWAITING_REPLY', 'AWAITING_REPLY', 'AWAITING', 'Waiting for creator reply', null, now);
          inv.invited_at = nowIso(now);
        }
        if (c.campaign_status === 'STOPPED') break;
      }
      recount(state);
      await this.finalizeIfComplete(state, now);
      await this.d.store.saveCampaign(state);
      return state;
    });
  }

  // ================= inbound =================
  async ingestInbound(campaignId: string, input: InboundInput, now = new Date()) {
    return withLock(campaignId, async () => {
      const state = await this.mustLoad(campaignId);
      const result = await this.handleInbound(state, input, now);
      recount(state);
      await this.finalizeIfComplete(state, now);
      await this.d.store.saveCampaign(state);
      return { state, result };
    });
  }

  private async handleInbound(state: CampaignState, input: InboundInput, now: Date) {
    const inv = this.resolveInvitation(state, input);
    if (!inv) {
      this.audit(state, 'INBOUND_UNMATCHED', 'SYSTEM', 'Inbound email did not match any invitation', { subject: input.subject, from: input.from }, null, now);
      return { matched: false as const, status: 'IGNORED' as const };
    }
    const creator = this.creatorOf(state, inv);
    const messageId = input.message_id ?? `sim-${inv.id}-${state.messages.length}`;
    // Never treat a message we sent ourselves as a creator reply (it shows up in the inbox when sender and creator share a mailbox).
    if (input.message_id && state.messages.some((m) => m.direction === 'OUTBOUND' && m.gmail_message_id === input.message_id)) {
      return { matched: true as const, invite_id: inv.invite_external_id, status: 'IGNORED' as const };
    }
    if (!(await this.d.store.claimKey('inbound', `${state.campaign.id}:${messageId}`))) {
      return { matched: true as const, invite_id: inv.invite_external_id, status: 'DUPLICATE' as const };
    }
    const msg: EmailMessage = {
      id: randomUUID(), campaign_id: state.campaign.id, invitation_id: inv.id, gmail_message_id: messageId, gmail_thread_id: input.thread_id ?? inv.gmail_thread_id,
      direction: 'INBOUND', sender: input.from ?? creator.email, recipient: 'manager-mailbox', subject: input.subject ?? `Re: [${inv.invite_external_id}]`,
      body: input.body, message_reference: 'CREATOR_REPLY', idempotency_key: null, received_at: input.received_at ?? nowIso(now), processed_at: null, processing_status: 'DEFERRED',
    };
    state.messages.push(msg);

    if (msg.sender.trim().toLowerCase() !== creator.email.trim().toLowerCase()) {
      msg.processing_status = 'IGNORED';
      this.audit(state, 'SENDER_MISMATCH', 'SYSTEM', `Sender ${msg.sender} is not the invited creator; ignored`, { messageId }, inv.id, now);
      return { matched: true as const, invite_id: inv.invite_external_id, status: 'IGNORED' as const };
    }
    if (this.paused(state) || (await this.killSwitch()).paused) {
      this.audit(state, 'INBOUND_DEFERRED', 'SYSTEM', 'Automation paused; reply stored and will be processed on resume', { messageId }, inv.id, now);
      return { matched: true as const, invite_id: inv.invite_external_id, status: 'DEFERRED' as const };
    }
    return this.processInbound(state, inv, creator, msg, input.classification, now);
  }

  private async processInbound(state: CampaignState, inv: Invitation, creator: Creator, msg: EmailMessage, override: unknown, now: Date) {
    const text = stripQuoted(msg.body) || msg.body;
    const ctx = { campaignId: state.campaign.id, invitationId: inv.id };
    let cls: Classification | null = null;
    let source = 'AI';
    if (override !== undefined) {
      const p = ClassificationSchema.safeParse(override);
      cls = p.success ? p.data : null;
      source = 'FIXTURE';
    } else {
      try {
        cls = await this.d.classifier.classify({ subject: msg.subject, body: text, offered_fee_major: Number(formatMajor(inv.offered_fee)), currency: state.campaign.currency, clarification_used: inv.clarification_used }, ctx);
      } catch (e) {
        this.audit(state, 'CLASSIFIER_ERROR', 'SYSTEM', (e as Error).message, {}, inv.id, now);
      }
    }
    // Deterministic opt-out net: independent of the model.
    if (keywordOptOut(text)) {
      cls = cls ? { ...cls, opt_out_detected: true } : { intent: 'OPT_OUT', requested_fee: null, accepted_fee: null, currency: state.campaign.currency, explicit_acceptance: false, special_requests: [], opt_out_detected: true, clarification_required: false, confidence: 100, explanation: 'Keyword opt-out safety net', evidence_spans: [] };
    }
    const usage = takeUsage(state.campaign.id, inv.id); // tokens/cost for this reply (null when no model was called)
    this.audit(state, 'REPLY_CLASSIFIED', 'AI', cls ? `${cls.intent} @${cls.confidence}% (${source})` : 'No valid classification', { classification: cls, message_id: msg.gmail_message_id, ...(usage ? { usage } : {}) }, inv.id, now);

    const decision = decide(inv, creator, cls);
    const before = inv.current_status;
    const applied = await this.applyDecision(state, inv, creator, decision, msg, now);
    // A reply whose response could not be delivered (outage / uncertain / paused) stays queued and is retried; never lost.
    const retry = !applied.applied && applied.retryable;
    msg.processed_at = retry ? null : nowIso(now);
    msg.processing_status = retry ? 'DEFERRED' : 'PROCESSED';
    return { matched: true as const, invite_id: inv.invite_external_id, status: (retry ? 'DEFERRED' : 'PROCESSED') as 'DEFERRED' | 'PROCESSED', previous_status: before, new_status: inv.current_status, decision: applied.decision, classification: cls };
  }

  // ================= decision execution =================
  private async applyDecision(state: CampaignState, inv: Invitation, creator: Creator, d: Decision, msg: EmailMessage | null, now: Date, actor: AuditLog['actor_type'] = 'SYSTEM') {
    if (d.noop) {
      this.event(state, inv, 'IGNORED', inv.current_status, inv.current_status, null, 'NOOP', d.reason, now);
      this.audit(state, 'REPLY_IGNORED', actor, d.reason, {}, inv.id, now);
      return { ...d, applied: true, retryable: false };
    }
    let decision = d;
    // Backend validation of any fee immediately before it is committed/sent (guardrail 6).
    for (const a of d.actions) {
      if (a.type === 'SEND_CREATOR' && (a.kind === 'CONFIRMATION' || a.kind === 'COUNTEROFFER')) {
        const v = validateCommitFee(a.fee, creator);
        if (!v.ok) {
          decision = { noop: false, newStatus: 'ESCALATION_PENDING', patch: {}, eventType: 'ESCALATED', decision: 'GUARDRAIL_BLOCK', reason: `Guardrail blocked fee: ${v.reason}`, extractedFee: a.fee ?? null, actions: [{ type: 'ESCALATE', escalationType: 'GUARDRAIL_VIOLATION', reason: `Guardrail blocked fee: ${v.reason}` }] };
          break;
        }
      }
    }

    const prev = inv.current_status;
    const ctx = { campaign: state.campaign, creator, invitation: inv };
    for (const a of decision.actions) {
      if (a.type === 'SET_OPT_OUT') {
        creator.opt_out_status = true;
        creator.updated_at = nowIso(now);
        if (!state.campaign.is_simulated) await this.suppress(creator.email);
      } else if (a.type === 'ESCALATE') {
        const esc = { id: randomUUID(), campaign_id: state.campaign.id, invitation_id: inv.id, escalation_type: a.escalationType, original_message_reference: msg?.gmail_message_id ?? null, reason: a.reason, manager_decision: null, resolution_status: 'OPEN' as const, created_at: nowIso(now), resolved_at: null };
        state.escalations.push(esc);
        const t = templates.managerEscalation(ctx, a.reason, msg?.body ?? '(no creator message)');
        const n = state.escalations.length;
        await this.trySend(state, { kind: 'MANAGER_ESCALATION', inv, creator, to: inv.manager_email, ...t, key: `INV:${inv.id}:ESCALATION:${n}`, now });
      } else {
        const sent = await this.sendCreatorAction(state, inv, creator, a, now, actor === 'MANAGER');
        if (!sent.ok) {
          this.event(state, inv, 'SEND_FAILED', prev, prev, decision.extractedFee, 'RETRY_LATER', `Could not send ${a.kind}; status unchanged`, now);
          return { ...decision, applied: false, retryable: sent.retryable }; // status & fee NOT advanced when delivery fails
        }
      }
    }
    Object.assign(inv, decision.patch);
    this.setStatus(state, inv, decision.newStatus, decision.eventType, decision.decision, decision.reason, decision.extractedFee, now, actor);
    return { ...decision, applied: true, retryable: false };
  }

  private async sendCreatorAction(state: CampaignState, inv: Invitation, creator: Creator, a: Extract<Action, { type: 'SEND_CREATOR' }>, now: Date, managerApproved: boolean) {
    const ctx = { campaign: state.campaign, creator, invitation: inv };
    let t = a.kind === 'CONFIRMATION' ? templates.confirmation(ctx, a.fee!) : a.kind === 'COUNTEROFFER' ? templates.counteroffer(ctx, a.fee!) : a.kind === 'CLARIFICATION' ? templates.clarification(ctx) : templates.decline(ctx);
    if (this.d.drafter && (a.kind === 'CONFIRMATION' || a.kind === 'COUNTEROFFER')) {
      const feeStr = formatMajor(a.fee!);
      const drafted = await this.d.drafter.draft({ intent: a.kind, creatorName: creator.name, mustContain: [feeStr], facts: [`Fee: ${feeStr} ${state.campaign.currency}`, `Campaign: ${state.campaign.campaign_name}`, `Deliverables: ${inv.deliverables}`, `Deadline: ${inv.posting_deadline}`] }, { campaignId: state.campaign.id, invitationId: inv.id });
      if (drafted) t = { subject: t.subject, body: drafted };
    }
    // Each closing/negotiation email kind can occur at most once per invitation, so the key is stable across retries.
    return this.trySend(state, { kind: a.kind, inv, creator, to: creator.email, ...t, fee: a.fee ?? null, key: `INV:${inv.id}:${a.kind}`, now, managerApproved, requiresApproval: managerApproved });
  }

  // ================= safe sending =================
  private async trySend(state: CampaignState, s: { kind: SendKind; inv?: Invitation; creator?: Creator; to: string; subject: string; body: string; fee?: number | null; key: string; now: Date; managerApproved?: boolean; requiresApproval?: boolean }): Promise<SendOutcome> {
    // Defence in depth: a simulated campaign can NEVER be wired to the real Gmail adapter.
    if (state.campaign.is_simulated && this.d.email.name === 'gmail') throw new Error('SAFETY: Gmail adapter used for a simulated campaign');
    const fail = (retryable: boolean, uncertain = false): SendOutcome => ({ ok: false, retryable, uncertain });
    const ks = await this.killSwitch();
    const pre = checkSendGate({ kind: s.kind, campaign: state.campaign, invitation: s.inv, creator: s.creator, fee: s.fee, killSwitch: ks, duplicate: false, managerApproved: s.managerApproved, requiresApproval: s.requiresApproval });
    if (!pre.ok) { this.audit(state, 'SEND_BLOCKED', 'SYSTEM', `${s.kind}: ${pre.reason}`, { to: s.to }, s.inv?.id ?? null, s.now); return fail(!!pre.retryable); }
    if (!state.campaign.is_simulated && (await this.isSuppressed(s.to)) && !MANAGER_ONLY.includes(s.kind)) {
      this.audit(state, 'SEND_BLOCKED', 'SYSTEM', `${s.kind}: address is on the global suppression list`, {}, s.inv?.id ?? null, s.now); return fail(false);
    }
    // Idempotent: already delivered earlier (e.g. confirmed by reconciliation) -> proceed without re-sending.
    const prior = state.messages.find((m) => m.direction === 'OUTBOUND' && m.idempotency_key === s.key);
    if (prior?.processing_status === 'SENT') return { ok: true, retryable: false, uncertain: false };
    if (prior?.processing_status === 'UNCERTAIN') { this.audit(state, 'SEND_BLOCKED', 'SYSTEM', `${s.kind}: delivery status unknown; waiting for reconciliation`, {}, s.inv?.id ?? null, s.now); return fail(true, true); }
    const scoped = `${state.campaign.id}:${s.key}`;
    if (!(await this.d.store.claimKey('send', scoped))) {
      this.audit(state, 'SEND_BLOCKED', 'SYSTEM', `${s.kind}: duplicate suppressed (${s.key})`, {}, s.inv?.id ?? null, s.now);
      return fail(false);
    }
    const outbound = (status: EmailMessage['processing_status'], messageId: string | null, threadId: string | null): EmailMessage => ({
      id: randomUUID(), campaign_id: state.campaign.id, invitation_id: s.inv?.id ?? null, gmail_message_id: messageId, gmail_thread_id: threadId,
      direction: 'OUTBOUND', sender: 'glowleaf-copilot', recipient: s.to, subject: s.subject, body: s.body, message_reference: s.kind, idempotency_key: s.key,
      received_at: nowIso(s.now), processed_at: nowIso(s.now), processing_status: status,
    });
    try {
      const res = await this.d.email.send({ to: s.to, subject: s.subject, body: s.body, threadId: s.inv?.gmail_thread_id });
      state.messages.push(outbound('SENT', res.messageId, res.threadId));
      if (s.inv && !MANAGER_ONLY.includes(s.kind)) { s.inv.gmail_thread_id ??= res.threadId; s.inv.last_outbound_at = nowIso(s.now); }
      state.campaign.delivery_failures = 0;
      this.audit(state, 'EMAIL_SENT', 'SYSTEM', `${s.kind} -> ${s.to}`, { subject: s.subject, fee: s.fee ?? null }, s.inv?.id ?? null, s.now);
      return { ok: true, retryable: false, uncertain: false };
    } catch (e) {
      if (e instanceof DeliveryUncertainError) {
        // Outcome unknown: the email MAY have gone out. Keep the idempotency key claimed (no blind retry) and reconcile first.
        state.messages.push(outbound('UNCERTAIN', null, null));
        this.audit(state, 'DELIVERY_UNCERTAIN', 'SYSTEM', `${s.kind} -> ${s.to}: ${e.message}`, {}, s.inv?.id ?? null, s.now);
        return fail(true, true);
      }
      await this.d.store.releaseKey('send', scoped);
      state.campaign.delivery_failures += 1;
      this.audit(state, 'EMAIL_FAILED', 'SYSTEM', `${s.kind}: ${(e as Error).message}`, {}, s.inv?.id ?? null, s.now);
      const k = checkCampaignKill(state.campaign);
      if (k.kill) { state.campaign.campaign_status = 'STOPPED'; state.campaign.stop_reason = k.reason; this.audit(state, 'CAMPAIGN_KILLED', 'SYSTEM', k.reason, {}, null, s.now); }
      return fail(true);
    }
  }

  /** Resolve UNCERTAIN sends by asking the mail provider what actually went out. Never re-sends blindly. */
  private async reconcile(state: CampaignState, now: Date) {
    const grace = Number(process.env.RECONCILE_GRACE_MS ?? 120_000);
    for (const m of state.messages.filter((x) => x.direction === 'OUTBOUND' && x.processing_status === 'UNCERTAIN')) {
      if (!this.d.email.findSent) continue; // provider can't tell us: stays UNCERTAIN for manual review
      let found: { messageId: string; threadId: string } | null;
      try { found = await this.d.email.findSent(m.recipient, m.subject, Date.parse(m.received_at) - 60_000); } catch { continue; }
      const inv = state.invitations.find((i) => i.id === m.invitation_id);
      if (found) {
        m.processing_status = 'SENT'; m.gmail_message_id = found.messageId; m.gmail_thread_id = found.threadId;
        if (inv && !MANAGER_ONLY.includes(m.message_reference as SendKind)) { inv.gmail_thread_id ??= found.threadId; inv.last_outbound_at = m.received_at; }
        this.audit(state, 'DELIVERY_RECONCILED_SENT', 'SYSTEM', `${m.message_reference} to ${m.recipient} was delivered`, {}, inv?.id ?? null, now);
      } else if (now.getTime() - Date.parse(m.received_at) >= grace) {
        m.processing_status = 'FAILED';
        await this.d.store.releaseKey('send', `${state.campaign.id}:${m.idempotency_key}`);
        this.audit(state, 'DELIVERY_RECONCILED_NOT_SENT', 'SYSTEM', `${m.message_reference} to ${m.recipient} was NOT delivered; retry allowed`, {}, inv?.id ?? null, now);
      }
    }
  }

  private async retryDeferred(state: CampaignState, now: Date) {
    for (const msg of state.messages.filter((m) => m.direction === 'INBOUND' && m.processing_status === 'DEFERRED')) {
      const inv = state.invitations.find((i) => i.id === msg.invitation_id);
      if (inv) await this.processInbound(state, inv, this.creatorOf(state, inv), msg, undefined, now);
    }
  }

  // ================= timers =================
  async tick(campaignId: string, now = new Date()) {
    return withLock(campaignId, async () => {
      const state = await this.mustLoad(campaignId);
      if (state.campaign.campaign_status !== 'RUNNING' || this.paused(state)) return state;
      const ks = await this.killSwitch();
      if (ks.paused) return state;
      await this.reconcile(state, now);
      await this.retryDeferred(state, now);
      const t = state.campaign.timing;
      for (const inv of [...state.invitations].sort((a, b) => a.position - b.position)) {
        if (!AWAITING.includes(inv.current_status) || !inv.last_outbound_at) continue;
        const creator = this.creatorOf(state, inv);
        if (creator.opt_out_status) continue;
        // Never nag a creator who already replied (queued reply) or whose last email has an unknown delivery status.
        if (state.messages.some((m) => m.invitation_id === inv.id && (m.processing_status === 'UNCERTAIN' || (m.direction === 'INBOUND' && m.processing_status === 'DEFERRED')))) continue;
        if (!inv.reminder_sent) {
          if (now.getTime() - Date.parse(inv.last_outbound_at) >= t.reminder_after_ms) {
            const tpl = templates.reminder({ campaign: state.campaign, creator, invitation: inv });
            const ok = (await this.trySend(state, { kind: 'REMINDER', inv, creator, to: creator.email, ...tpl, fee: inv.offered_fee, key: `INV:${inv.id}:REMINDER`, now })).ok;
            if (ok) { inv.reminder_sent = true; inv.reminder_sent_at = nowIso(now); this.setStatus(state, inv, 'REMINDER_SENT', 'REMINDER_SENT', 'REMIND', 'No reply within reminder interval', null, now); }
          }
        } else {
          const ref = Math.max(Date.parse(inv.reminder_sent_at ?? inv.last_outbound_at), Date.parse(inv.last_outbound_at));
          if (now.getTime() - ref >= t.no_response_after_reminder_ms) {
            this.setStatus(state, inv, 'NO_RESPONSE', 'NO_RESPONSE', 'CLOSE_NO_RESPONSE', 'No reply after the reminder window', null, now);
          }
        }
      }
      recount(state);
      await this.finalizeIfComplete(state, now);
      await this.d.store.saveCampaign(state);
      return state;
    });
  }

  // ================= escalations =================
  async resolveEscalation(campaignId: string, ref: { escalation_id?: string; invite_id?: string }, decision: ManagerDecision, note: string | undefined, actor: string, now = new Date()) {
    return withLock(campaignId, async () => {
      const state = await this.mustLoad(campaignId);
      const esc = state.escalations.find((e) => e.resolution_status === 'OPEN' && (ref.escalation_id ? e.id === ref.escalation_id : state.invitations.find((i) => i.id === e.invitation_id)?.invite_external_id === ref.invite_id));
      if (!esc) throw new HttpError(404, 'No open escalation found');
      const inv = state.invitations.find((i) => i.id === esc.invitation_id)!;
      const creator = this.creatorOf(state, inv);
      esc.manager_decision = `${decision}${note ? `: ${note}` : ''}`;
      esc.resolution_status = 'RESOLVED';
      esc.resolved_at = nowIso(now);
      this.audit(state, 'ESCALATION_RESOLVED', 'MANAGER', `${decision} by ${actor}`, { note }, inv.id, now);
      if (isFinal(inv.current_status)) {
        this.audit(state, 'ESCALATION_RESOLVED_AFTER_REPORT', 'MANAGER', `Invitation already ${inv.current_status}; manager handles it manually`, {}, inv.id, now);
      } else {
        const d = resolveEscalationDecision(inv, creator, decision);
        await this.applyDecision(state, inv, creator, d, null, now, 'MANAGER');
      }
      recount(state);
      await this.finalizeIfComplete(state, now);
      await this.d.store.saveCampaign(state);
      return state;
    });
  }

  // ================= pause / resume =================
  async setKillSwitch(paused: boolean, by: string, reason: string) {
    const ks: KillSwitch = { paused, by, reason, at: new Date().toISOString() };
    await this.d.store.setSetting('kill_switch', ks);
    const log = (await this.d.store.getSetting<KillSwitch[]>('kill_switch_log')) ?? [];
    await this.d.store.setSetting('kill_switch_log', [...log, ks].slice(-200));
    if (!paused) {
      for (const c of await this.d.store.listCampaigns()) {
        // Live campaigns are drained by the scheduled cycle (which owns the real mail adapter), never by this adapter-less switch.
        if (c.campaign_status === 'RUNNING' && c.is_simulated) await this.drainDeferred(c.id);
      }
    }
    return ks;
  }

  async drainDeferred(campaignId: string, now = new Date()) {
    return withLock(campaignId, async () => {
      const state = await this.mustLoad(campaignId);
      if ((await this.killSwitch()).paused || state.campaign.campaign_status !== 'RUNNING') return state;
      await this.retryDeferred(state, now);
      recount(state);
      await this.finalizeIfComplete(state, now);
      await this.d.store.saveCampaign(state);
      return state;
    });
  }

  async killSwitch(): Promise<KillSwitch> {
    return (await this.d.store.getSetting<KillSwitch>('kill_switch')) ?? DEFAULT_KILL_SWITCH;
  }

  /** Per-campaign pause/resume (campaign-level emergency stop). */
  async setCampaignPaused(campaignId: string, paused: boolean, by: string, reason: string) {
    return withLock(campaignId, async () => {
      const state = await this.mustLoad(campaignId);
      if (state.campaign.campaign_status === 'COMPLETED' || state.campaign.campaign_status === 'VALIDATION_FAILED') return state;
      state.campaign.campaign_status = paused ? 'PAUSED' : 'RUNNING';
      this.audit(state, paused ? 'CAMPAIGN_PAUSED' : 'CAMPAIGN_RESUMED', 'MANAGER', `${by}: ${reason}`, {}, null, new Date());
      await this.d.store.saveCampaign(state);
      return state;
    });
  }

  // ================= completion =================
  private async finalizeIfComplete(state: CampaignState, now: Date) {
    const c = state.campaign;
    if (c.report_sent_at || c.campaign_status !== 'RUNNING' || state.invitations.length === 0) return;
    if (state.invitations.some((i) => !isFinal(i.current_status) && i.current_status !== 'ESCALATION_PENDING')) return;
    const pending = state.invitations.filter((i) => i.current_status === 'ESCALATION_PENDING');
    // Policy B: unresolved escalations BLOCK the report until the manager resolves them.
    if (pending.length && c.escalation_policy === 'block_until_resolved') return;
    if (pending.length) {
      for (const i of pending) this.setStatus(state, i, 'ESCALATED', 'ESCALATED_FINAL', 'REPORT_AS_ESCALATED', 'All other invitations are final; open escalation reported to the manager', null, now);
    }
    recount(state);
    const to = c.manager_email ?? state.invitations[0].manager_email;
    const body = buildSummaryText(state);
    const ok = (await this.trySend(state, { kind: 'MANAGER_SUMMARY', to, subject: config.summarySubject, body, key: 'SUMMARY', now })).ok;
    if (ok) {
      c.report_sent_at = nowIso(now);
      c.campaign_status = 'COMPLETED';
      this.audit(state, 'CAMPAIGN_COMPLETED', 'SYSTEM', 'All invitations final; summary sent', {}, null, now);
    } else if (pending.length) {
      // Do not leave invitations as ESCALATED if the report never went out: nothing to roll back (statuses are legitimately final).
    }
  }

  // ================= helpers =================
  private paused(state: CampaignState) { return state.campaign.campaign_status === 'PAUSED' || state.campaign.campaign_status === 'STOPPED'; }

  async mustLoad(id: string): Promise<CampaignState> {
    const s = await this.d.store.getCampaign(id);
    if (!s) throw new HttpError(404, `Campaign ${id} not found`);
    return s;
  }
  private creatorOf(state: CampaignState, inv: Invitation) { return state.creators.find((c) => c.id === inv.creator_id)!; }

  canHandle(state: CampaignState, i: InboundInput) { return !!this.resolveInvitation(state, i); }

  private resolveInvitation(state: CampaignState, i: InboundInput): Invitation | undefined {
    const byExt = (x: string) => state.invitations.find((v) => v.invite_external_id.toLowerCase() === x.trim().toLowerCase());
    if (i.invite_id) return byExt(i.invite_id);
    if (i.thread_id) { const t = state.invitations.find((v) => v.gmail_thread_id === i.thread_id); if (t) return t; }
    const tag = /\[([^\]\s]+)\]/.exec(i.subject ?? '');
    return tag ? byExt(tag[1]) : undefined;
  }

  private setStatus(state: CampaignState, inv: Invitation, to: InvitationStatus, eventType: string, decision: string, reason: string, fee: number | null, now: Date, actor: AuditLog['actor_type'] = 'SYSTEM') {
    const from = inv.current_status;
    assertTransition(from, to);
    inv.current_status = to;
    inv.updated_at = nowIso(now);
    this.event(state, inv, eventType, from, to, fee, decision, reason, now);
    if (from !== to) this.audit(state, 'STATUS_CHANGED', actor, `${from} -> ${to}: ${reason}`, { fee }, inv.id, now);
  }

  private event(state: CampaignState, inv: Invitation, type: string, prev: InvitationStatus | null, next: InvitationStatus | null, fee: number | null, decision: string, reason: string, now: Date) {
    state.events.push({ id: randomUUID(), campaign_id: state.campaign.id, invitation_id: inv.id, event_type: type, previous_status: prev, new_status: next, extracted_fee: fee, decision, reason, created_at: nowIso(now) });
  }

  private audit(state: CampaignState, action: string, actor: AuditLog['actor_type'], reason: string, metadata: Record<string, unknown>, invitationId: string | null, now: Date) {
    state.audit.push({ id: randomUUID(), campaign_id: state.campaign.id, invitation_id: invitationId, action, actor_type: actor, reason, metadata, created_at: nowIso(now) });
  }

  private async suppress(email: string) {
    const list = (await this.d.store.getSetting<string[]>('suppression')) ?? [];
    const e = email.toLowerCase();
    if (!list.includes(e)) await this.d.store.setSetting('suppression', [...list, e]);
  }
  private async isSuppressed(email: string) {
    return ((await this.d.store.getSetting<string[]>('suppression')) ?? []).includes(email.toLowerCase());
  }
}

export interface SendOutcome { ok: boolean; retryable: boolean; uncertain: boolean }
const MANAGER_ONLY: SendKind[] = ['MANAGER_ESCALATION', 'MANAGER_SUMMARY', 'MANAGER_VALIDATION_FAILURE'];

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function stripUndef<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>;
}
function findManagerEmail(raw: RawInput): string | null {
  for (const r of raw.sheets.invitations ?? []) {
    const m = canonicalizeRow(r, raw.columnMap).manager_email;
    if (isEmail(typeof m === 'string' ? m.trim() : m)) return String(m).trim();
  }
  return null;
}
function preserveInput(raw: RawInput) {
  return JSON.parse(JSON.stringify({ sheets: raw.sheets, sheetNames: raw.sheetNames }, (_k, v) => (typeof v === 'string' && v.length > 500 ? v.slice(0, 500) : v)));
}

export { fromJson, toMinor };
