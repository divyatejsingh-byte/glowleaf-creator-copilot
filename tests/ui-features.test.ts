import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { POST as evaluate } from '@/app/api/evaluate/route';
import { parseWorkbook } from '@/lib/engine/parse-input';
import { validateInput } from '@/lib/engine/validation';
import { buildSampleWorkbook, SAMPLES, type SampleKind } from '@/lib/sample-workbooks';
import { view } from '@/lib/services/view';
import { formatDuration, replyTurns, SIM_BUTTONS, simReplyBody, slaSummary, threadFor, timerAdvanceMs, type SimKind } from '@/lib/ui-helpers';
import { resetRateLimits } from '@/lib/security';
import { fresh } from './helpers';

const sample = async (k: SampleKind) => Buffer.from(await buildSampleWorkbook(k, ExcelJS));
const codes = (r: ReturnType<typeof validateInput>) => r.errors.map((e) => e.code);

describe('sample workbooks (client-side generator)', () => {
  it('exposes exactly the three requested downloads with the requested labels', () => {
    expect(Object.values(SAMPLES).map((s) => s.label)).toEqual(['Download Valid Sample (.xlsx)', 'Download Invalid Fees/Emails (.xlsx)', 'Download Broken Reference (.xlsx)']);
  });

  it('valid sample: 5 creators / 5 invitations, passes whole-file validation, extra Guide sheet is harmless', async () => {
    const r = validateInput(await parseWorkbook(await sample('valid')));
    expect(r.ok).toBe(true);
    expect(r.creators).toHaveLength(5);
    expect(r.invitations.map((i) => i.invite_external_id)).toEqual(['INV-001', 'INV-002', 'INV-003', 'INV-004', 'INV-005']);
    expect(r.warnings.filter((w) => w.severity === 'warning' && w.code !== 'DEADLINE_IN_PAST')).toEqual([]);
  });

  it('invalid fees/emails sample triggers fatal validation errors (invalid email, standard > max, negative fee)', async () => {
    const r = validateInput(await parseWorkbook(await sample('invalid_fees_emails')));
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(expect.arrayContaining(['INVALID_CREATOR_EMAIL', 'FEE_STRUCTURE', 'INVALID_STANDARD_FEE']));
  });

  it('broken reference sample: invitation references a non-existent creator_id', async () => {
    const r = validateInput(await parseWorkbook(await sample('broken_reference')));
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(['UNKNOWN_CREATOR']);
    expect(r.errors[0].message).toContain('C999');
  });

  it('both broken samples come back as HTTP 422 from the public evaluator and contact nobody', async () => {
    resetRateLimits();
    for (const k of ['invalid_fees_emails', 'broken_reference'] as SampleKind[]) {
      const fd = new FormData();
      fd.set('file', new File([await sample(k)], 'x.xlsx'));
      const res = await evaluate(new Request('http://localhost/api/evaluate', { method: 'POST', body: fd }));
      expect(res.status).toBe(422);
      expect((await res.json()).emails_sent_to_creators).toBe(0);
    }
  });
});

describe('reply simulator drives the real negotiation engine', () => {
  async function interactive() {
    const { svc } = fresh();
    const parsed = await parseWorkbook(await sample('valid'));
    const created = await svc.createCampaign(parsed, { mode: 'evaluation', escalationPolicy: 'block_until_resolved' });
    const id = created.campaign.campaign.id;
    await svc.launch(id);
    const fire = async (inv: string, kind: SimKind) => {
      const s = await svc.mustLoad(id);
      const maxFee = Number(s.creators.find((c) => c.id === s.invitations.find((i) => i.invite_external_id === inv)!.creator_id)!.max_approved_fee) / 100;
      await svc.ingestInbound(id, { invite_id: inv, body: simReplyBody(kind, maxFee) });
      return view(await svc.mustLoad(id));
    };
    const status = async (inv: string) => view(await svc.mustLoad(id)).invitations.find((i) => i.invite_id === inv)!;
    return { svc, id, fire, status };
  }

  it('Simulate Acceptance -> CONFIRMED at the offered fee, summary updates', async () => {
    const { fire, status } = await interactive();
    const v = await fire('INV-001', 'accept');
    expect((await status('INV-001'))).toMatchObject({ status: 'CONFIRMED', final_agreed_fee: 12000 });
    expect(v.summary_text.split('\n')[0]).toBe('INV-001 | CONFIRMED | 12000');
    expect(v.report_sent).toBe(false); // others still pending: never claims completion early
  });

  it('Simulate Counter Above Max -> exactly one counter at max, then acceptance confirms at max', async () => {
    const { fire, status } = await interactive();
    await fire('INV-002', 'counter_above_max');
    expect(await status('INV-002')).toMatchObject({ status: 'NEGOTIATING', offered_fee: 14000, max_counter_used: true });
    await fire('INV-002', 'accept');
    expect(await status('INV-002')).toMatchObject({ status: 'CONFIRMED', final_agreed_fee: 14000 });
  });

  it('a second above-max ask is DECLINED (no second counteroffer)', async () => {
    const { svc, id, fire, status } = await interactive();
    await fire('INV-003', 'counter_above_max');
    await fire('INV-003', 'counter_above_max');
    expect((await status('INV-003')).status).toBe('DECLINED');
    expect((await svc.mustLoad(id)).messages.filter((m) => m.message_reference === 'COUNTEROFFER')).toHaveLength(1);
  });

  it('Simulate Exclusivity Ask -> ESCALATION_PENDING; Approve Terms confirms, manager is emailed with the exact subject', async () => {
    const { svc, id, fire, status } = await interactive();
    await fire('INV-004', 'exclusivity');
    expect((await status('INV-004')).status).toBe('ESCALATION_PENDING');
    expect((await svc.mustLoad(id)).messages.find((m) => m.message_reference === 'MANAGER_ESCALATION')?.subject).toBe('ESCALATION [INV-004]');
    await svc.resolveEscalation(id, { invite_id: 'INV-004' }, 'APPROVE', 'ok', 'sandbox-operator');
    expect(await status('INV-004')).toMatchObject({ status: 'CONFIRMED', final_agreed_fee: 15000 });
  });

  it('Reject & Decline resolves an escalation as DECLINED', async () => {
    const { svc, id, fire, status } = await interactive();
    await fire('INV-004', 'exclusivity');
    await svc.resolveEscalation(id, { invite_id: 'INV-004' }, 'REJECT', undefined, 'sandbox-operator');
    expect((await status('INV-004')).status).toBe('DECLINED');
  });

  it('Simulate Unclear Reply asks once; Simulate Opt-Out suppresses', async () => {
    const { fire, status } = await interactive();
    await fire('INV-005', 'unclear');
    expect(await status('INV-005')).toMatchObject({ status: 'AWAITING_CLARIFICATION', clarification_used: true });
    await fire('INV-005', 'opt_out');
    expect(await status('INV-005')).toMatchObject({ status: 'OPT_OUT', opted_out: true });
  });

  it('Trigger Reminder / Timeout: first trigger sends one reminder, second closes NO RESPONSE; a full run completes with a report', async () => {
    const { svc, id, fire, status } = await interactive();
    await fire('INV-001', 'accept');
    await fire('INV-002', 'opt_out');
    await fire('INV-003', 'opt_out');
    await fire('INV-004', 'opt_out');
    const timing = view(await svc.mustLoad(id)).timing;
    await svc.tick(id, new Date(Date.now() + timerAdvanceMs(false, timing)));
    expect((await status('INV-005')).status).toBe('REMINDER_SENT');
    await svc.tick(id, new Date(Date.now() + timerAdvanceMs(false, timing))); // repeating the first trigger must not add a second reminder
    expect((await svc.mustLoad(id)).messages.filter((m) => m.message_reference === 'REMINDER')).toHaveLength(1);
    await svc.tick(id, new Date(Date.now() + timerAdvanceMs(true, timing)));
    expect((await status('INV-005')).status).toBe('NO_RESPONSE');
    const v = view(await svc.mustLoad(id));
    expect(v.status).toBe('COMPLETED');
    expect(v.summary_text).toBe(['INV-001 | CONFIRMED | 12000', 'INV-002 | DECLINED |', 'INV-003 | DECLINED |', 'INV-004 | DECLINED |', 'INV-005 | NO RESPONSE |'].join('\n'));
  });

  it('button set matches the spec', () => {
    expect(SIM_BUTTONS.map((b) => b.label)).toEqual(['Simulate Acceptance', 'Simulate Counter Above Max', 'Simulate Exclusivity Ask', 'Simulate Unclear Reply', 'Simulate Opt-Out']);
  });
});

describe('inspector data: thread and classifier-vs-decision pairing (additive view fields)', () => {
  it('exposes classifications, timing and timestamps without removing existing fields', async () => {
    const { svc } = fresh();
    const created = await svc.createCampaign(await parseWorkbook(await sample('valid')), { mode: 'evaluation' });
    const id = created.campaign.campaign.id;
    await svc.launch(id);
    await svc.ingestInbound(id, { invite_id: 'INV-002', body: simReplyBody('counter_above_max', 14000) });
    await svc.ingestInbound(id, { invite_id: 'INV-002', body: simReplyBody('accept', 14000) });
    const v = view(await svc.mustLoad(id));
    for (const k of ['campaign_id', 'status', 'counts', 'summary_text', 'summary_email', 'invitations', 'outbox', 'inbox', 'events', 'escalations', 'audit']) expect(v).toHaveProperty(k);
    expect(Date.parse(v.created_at)).not.toBeNaN();
    expect(v.timing.reminder_after_ms).toBeGreaterThan(0);

    const turns = replyTurns('INV-002', v);
    expect(turns).toHaveLength(2);
    expect(turns[0].classification).toMatchObject({ intent: 'COUNTEROFFER', requested_fee: 20000 });
    expect(turns[0].classification.confidence).toBeGreaterThanOrEqual(90);
    expect(turns[0].decision).toMatchObject({ type: 'COUNTEROFFER_SENT', decision: 'COUNTER_AT_MAX', fee: 20000 });
    expect(turns[1].classification.intent).toBe('ACCEPTANCE');
    expect(turns[1].decision).toMatchObject({ type: 'CONFIRMED', to: 'CONFIRMED', fee: 14000 });
    expect(Array.isArray(turns[0].classification.evidence_spans)).toBe(true);

    const thread = threadFor('INV-002', v);
    expect(thread.map((m) => m.direction)).toEqual(['OUT', 'IN', 'OUT', 'IN', 'OUT']); // invitation, reply, counter, accept, confirmation
    expect(thread.every((m) => m.subject.startsWith('[INV-002]') || m.direction === 'IN')).toBe(true);
    expect(thread[0].subject).toBe('[INV-002] Glowleaf Creator Collaboration');
  });
});

describe('SLA indicator', () => {
  const t0 = Date.parse('2026-01-01T00:00:00Z');
  const iso = (ms: number) => new Date(ms).toISOString();

  it('active campaign: elapsed/remaining plus explicit creator and manager dependencies', () => {
    const s = slaSummary({ createdAt: iso(t0), nowMs: t0 + 12 * 60_000 + 31_000, reportSentAt: null, awaitingCreators: 3, pendingManager: 1 });
    expect(s.state).toBe('on_track');
    expect(s.headline).toBe('12m 31s elapsed · 1h 47m left of 2h');
    expect(s.note).toContain('3 creator replies pending');
    expect(s.note).toContain('1 manager decision pending');
    expect(s.note).toContain('outside the 2-hour processing target');
  });
  it('singular wording, at-risk and breached states', () => {
    expect(slaSummary({ createdAt: iso(t0), nowMs: t0 + 1000, reportSentAt: null, awaitingCreators: 1, pendingManager: 0 }).note).toContain('1 creator reply pending');
    expect(slaSummary({ createdAt: iso(t0), nowMs: t0 + 95 * 60_000, reportSentAt: null, awaitingCreators: 2, pendingManager: 0 }).state).toBe('at_risk');
    const b = slaSummary({ createdAt: iso(t0), nowMs: t0 + 3 * 3600_000, reportSentAt: null, awaitingCreators: 2, pendingManager: 2 });
    expect(b.state).toBe('breached');
    expect(b.note).toContain('pending');
  });
  it('finished campaign states the completion time and never claims it while work is pending', () => {
    const f = slaSummary({ createdAt: iso(t0), nowMs: t0 + 10 * 3600_000, reportSentAt: iso(t0 + 42 * 60_000), awaitingCreators: 0, pendingManager: 0 });
    expect(f).toMatchObject({ state: 'finished', headline: 'Finished in 42m 00s · within 2h SLA' });
    const pending = slaSummary({ createdAt: iso(t0), nowMs: t0 + 42 * 60_000, reportSentAt: null, awaitingCreators: 1, pendingManager: 0 });
    expect(pending.state).not.toBe('finished');
  });
  it('a simulated report time ahead of the wall clock is clamped to now', () => {
    const f = slaSummary({ createdAt: iso(t0), nowMs: t0 + 5000, reportSentAt: iso(t0 + 48 * 3600_000), awaitingCreators: 0, pendingManager: 0 });
    expect(f.elapsedMs).toBe(5000);
  });
  it('formats durations', () => {
    expect(formatDuration(75_000)).toBe('1m 15s');
    expect(formatDuration(3 * 3600_000 + 5 * 60_000)).toBe('3h 05m');
  });
});
