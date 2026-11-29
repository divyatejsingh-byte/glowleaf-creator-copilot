/** Every negotiation rule tested independently, plus property tests over the pure decision engine. */
import { describe, expect, it } from 'vitest';
import { INTENTS, type Classification } from '@/lib/ai/schema';
import { decide } from '@/lib/engine/negotiation';
import type { Creator, Invitation } from '@/lib/types';
import { fresh, launched, st } from './helpers';

const creator: Creator = { id: 'c', campaign_id: 'x', creator_external_id: 'C1', name: 'A', email: 'a@x.test', niche: null, standard_fee: 1000000, max_approved_fee: 1200000, opt_out_status: false, created_at: '', updated_at: '' };
const inv = (o: Partial<Invitation> = {}): Invitation => ({
  id: 'i', invite_external_id: 'INV-001', campaign_id: 'x', creator_id: 'c', deliverables: 'x', posting_deadline: '2099-01-01', offered_fee: 1000000, requested_fee: null, final_agreed_fee: null,
  current_status: 'AWAITING_REPLY', max_counter_used: false, clarification_used: false, reminder_sent: false, manager_email: 'm@x.test', gmail_thread_id: null, position: 0,
  invited_at: null, last_outbound_at: null, reminder_sent_at: null, created_at: '', updated_at: '', ...o,
});
const cls = (o: Partial<Classification> = {}): Classification => ({
  intent: 'UNCLEAR', requested_fee: null, accepted_fee: null, currency: 'INR', explicit_acceptance: false, special_requests: [], opt_out_detected: false,
  clarification_required: false, confidence: 95, explanation: '', evidence_spans: [], ...o,
});

describe('decide(): each rule in isolation', () => {
  it('explicit acceptance -> CONFIRMED at offered fee', () => {
    const d = decide(inv(), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true }));
    expect([d.newStatus, d.patch.final_agreed_fee]).toEqual(['CONFIRMED', 1000000]);
  });
  it('ACCEPTANCE without explicit_acceptance is never CONFIRMED', () => {
    const d = decide(inv(), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: false }));
    expect(d.newStatus).toBe('AWAITING_CLARIFICATION');
  });
  it('counter below standard -> locked in at that fee', () => {
    const d = decide(inv(), creator, cls({ intent: 'COUNTEROFFER', requested_fee: 9000 }));
    expect([d.newStatus, d.patch.final_agreed_fee]).toEqual(['CONFIRMED', 900000]);
  });
  it('counter between standard and max -> accepted at requested', () => {
    const d = decide(inv(), creator, cls({ intent: 'COUNTEROFFER', requested_fee: 11000 }));
    expect([d.newStatus, d.patch.final_agreed_fee]).toEqual(['CONFIRMED', 1100000]);
  });
  it('counter exactly at max is accepted', () => {
    expect(decide(inv(), creator, cls({ intent: 'COUNTEROFFER', requested_fee: 12000 })).patch.final_agreed_fee).toBe(1200000);
  });
  it('counter above max -> one counteroffer AT max_fee, NEGOTIATING', () => {
    const d = decide(inv(), creator, cls({ intent: 'COUNTEROFFER', requested_fee: 13000 }));
    expect(d.newStatus).toBe('NEGOTIATING');
    expect(d.patch).toMatchObject({ offered_fee: 1200000, max_counter_used: true });
    expect(d.actions).toEqual([{ type: 'SEND_CREATOR', kind: 'COUNTEROFFER', fee: 1200000 }]);
  });
  it('acceptance of the max counter -> CONFIRMED at max', () => {
    const d = decide(inv({ current_status: 'NEGOTIATING', offered_fee: 1200000, max_counter_used: true }), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true }));
    expect([d.newStatus, d.patch.final_agreed_fee]).toEqual(['CONFIRMED', 1200000]);
  });
  it('rejection of the max counter -> DECLINED', () => {
    const d = decide(inv({ current_status: 'NEGOTIATING', offered_fee: 1200000, max_counter_used: true }), creator, cls({ intent: 'DECLINE' }));
    expect(d.newStatus).toBe('DECLINED');
  });
  it('attempted SECOND max counter -> DECLINED, no counteroffer action', () => {
    const d = decide(inv({ current_status: 'NEGOTIATING', offered_fee: 1200000, max_counter_used: true }), creator, cls({ intent: 'COUNTEROFFER', requested_fee: 20000 }));
    expect(d.newStatus).toBe('DECLINED');
    expect(d.actions.some((a) => a.type === 'SEND_CREATOR' && a.kind === 'COUNTEROFFER')).toBe(false);
  });
  it('explicit decline', () => {
    expect(decide(inv(), creator, cls({ intent: 'DECLINE' })).newStatus).toBe('DECLINED');
  });
  it('first unclear -> clarification once; second unclear -> DECLINED', () => {
    const a = decide(inv(), creator, cls({ intent: 'UNCLEAR' }));
    expect([a.newStatus, a.patch.clarification_used]).toEqual(['AWAITING_CLARIFICATION', true]);
    expect(decide(inv({ clarification_used: true, current_status: 'AWAITING_CLARIFICATION' }), creator, cls({ intent: 'UNCLEAR' })).newStatus).toBe('DECLINED');
  });
  it('ambiguous acceptance ("sounds great") with 88% confidence clarifies, never confirms', () => {
    const d = decide(inv(), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: false, confidence: 88 }));
    expect(d.newStatus).toBe('AWAITING_CLARIFICATION');
  });
  it('multiple requested fees (UNCLEAR) never pick a fee', () => {
    const d = decide(inv(), creator, cls({ intent: 'UNCLEAR', requested_fee: null, confidence: 78 }));
    expect(d.patch.final_agreed_fee).toBeUndefined();
    expect(d.newStatus).toBe('AWAITING_CLARIFICATION');
  });
  it.each([
    ['exclusivity', { intent: 'EXCLUSIVITY_REQUEST' as const }],
    ['paid ad usage rights', { intent: 'AD_USAGE_REQUEST' as const }],
    ['extended licensing', { intent: 'OTHER_SPECIAL_REQUEST' as const, special_requests: ['Extended content licensing'] }],
    ['additional deliverables', { intent: 'OTHER_SPECIAL_REQUEST' as const, special_requests: ['Two extra reels'] }],
    ['special request hidden under a COUNTEROFFER intent', { intent: 'COUNTEROFFER' as const, requested_fee: 11000, special_requests: ['usage rights'] }],
    ['special request with LOW confidence', { intent: 'EXCLUSIVITY_REQUEST' as const, confidence: 40 }],
  ])('%s -> ESCALATION_PENDING, never accepted/rejected, manager notified', (_n, o) => {
    const d = decide(inv(), creator, cls(o));
    expect(d.newStatus).toBe('ESCALATION_PENDING');
    expect(d.actions).toEqual([expect.objectContaining({ type: 'ESCALATE' })]);
    expect(d.patch.final_agreed_fee).toBeUndefined();
  });
  it('confidence bands: <70 escalate; 70-89 clarify once then escalate; >=90 normal', () => {
    expect(decide(inv(), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true, confidence: 69 })).newStatus).toBe('ESCALATION_PENDING');
    expect(decide(inv(), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true, confidence: 70 })).newStatus).toBe('AWAITING_CLARIFICATION');
    expect(decide(inv({ clarification_used: true }), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true, confidence: 89 })).newStatus).toBe('ESCALATION_PENDING');
    expect(decide(inv(), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true, confidence: 90 })).newStatus).toBe('CONFIRMED');
  });
  it('final invitations ignore any further reply; paused escalation ignores non-opt-out replies', () => {
    expect(decide(inv({ current_status: 'DECLINED' }), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true })).noop).toBe(true);
    expect(decide(inv({ current_status: 'ESCALATION_PENDING' }), creator, cls({ intent: 'ACCEPTANCE', explicit_acceptance: true })).noop).toBe(true);
  });
  it('null classification (invalid AI output) escalates', () => {
    expect(decide(inv(), creator, null).newStatus).toBe('ESCALATION_PENDING');
  });
});

describe('invariants (property tests over the classification space)', () => {
  // Deterministic PRNG so failures are reproducible.
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  const fees = [null, 0, 1, 5000, 9999.99, 10000, 11999, 12000, 12000.01, 12001, 50000, 1e9, -5, NaN];
  const statuses = ['AWAITING_REPLY', 'NEGOTIATING', 'AWAITING_CLARIFICATION', 'REMINDER_SENT', 'ESCALATION_PENDING', 'CONFIRMED', 'DECLINED'] as const;
  const random = (): [Invitation, Classification] => [
    inv({ current_status: pick(statuses), max_counter_used: rnd() < 0.4, clarification_used: rnd() < 0.4, offered_fee: rnd() < 0.5 ? 1000000 : 1200000 }),
    cls({
      intent: pick(INTENTS), requested_fee: pick(fees) as number | null, accepted_fee: pick(fees) as number | null, explicit_acceptance: rnd() < 0.5,
      opt_out_detected: rnd() < 0.2, special_requests: rnd() < 0.2 ? ['x'] : [], confidence: Math.floor(rnd() * 101), currency: rnd() < 0.8 ? 'INR' : 'USD',
    }),
  ];

  it('opt-out overrides every other classification and every non-final status', () => {
    for (let n = 0; n < 3000; n++) {
      const [i, c] = random();
      const d = decide(i, creator, { ...c, opt_out_detected: true });
      if (['CONFIRMED', 'DECLINED'].includes(i.current_status)) expect(d.noop).toBe(true);
      else {
        expect(d.newStatus).toBe('OPT_OUT');
        expect(d.actions).toEqual([{ type: 'SET_OPT_OUT' }]); // no email of any kind
      }
    }
    for (const intent of INTENTS) expect(decide(inv(), creator, cls({ intent: 'OPT_OUT' === intent ? intent : intent, opt_out_detected: true })).newStatus).toBe('OPT_OUT');
  });

  it('CONFIRMED only with explicit acceptance of the offered fee OR an explicit numeric fee <= max; never above max', () => {
    let confirmed = 0;
    for (let n = 0; n < 20000; n++) {
      const [i, c] = random();
      const d = decide(i, creator, c);
      if (d.newStatus === 'CONFIRMED' && !d.noop) {
        confirmed++;
        const fee = d.patch.final_agreed_fee!;
        expect(fee).toBeGreaterThan(0);
        expect(fee).toBeLessThanOrEqual(creator.max_approved_fee);
        const explicitFee = (c.intent === 'COUNTEROFFER' && c.requested_fee !== null) || (c.intent === 'ACCEPTANCE' && c.accepted_fee !== null);
        const explicitAccept = c.intent === 'ACCEPTANCE' && c.explicit_acceptance;
        expect(explicitAccept || explicitFee).toBe(true);
        expect(c.confidence).toBeGreaterThanOrEqual(90);
        expect(c.special_requests).toHaveLength(0);
        expect(c.opt_out_detected).toBe(false);
      }
    }
    expect(confirmed).toBeGreaterThan(20); // the property was actually exercised
  });

  it('no sent/offered fee ever exceeds max_fee, and at most one max counter can ever be issued', () => {
    for (let n = 0; n < 20000; n++) {
      const [i, c] = random();
      const d = decide(i, creator, c);
      for (const a of d.actions) if (a.type === 'SEND_CREATOR' && a.fee !== undefined) expect(a.fee).toBeLessThanOrEqual(creator.max_approved_fee);
      if (d.patch.offered_fee !== undefined) expect(d.patch.offered_fee).toBeLessThanOrEqual(creator.max_approved_fee);
      if (i.max_counter_used) expect(d.actions.some((a) => a.type === 'SEND_CREATOR' && a.kind === 'COUNTEROFFER')).toBe(false);
    }
  });

  it('clarification is never requested twice', () => {
    for (let n = 0; n < 10000; n++) {
      const [i, c] = random();
      const d = decide(i, creator, c);
      if (i.clarification_used) expect(d.actions.some((a) => a.type === 'SEND_CREATOR' && a.kind === 'CLARIFICATION')).toBe(false);
    }
  });
});

describe('end-to-end through the service (heuristic classifier)', () => {
  const run = async (body: string, extra: object = {}) => {
    const { svc } = fresh();
    const id = await launched(svc);
    await svc.ingestInbound(id, { invite_id: 'INV-001', body, ...extra });
    return { svc, id, inv: await st(svc, id, 'INV-001') };
  };
  it('extended licensing', async () => expect((await run('Happy to do it if you take a perpetual license for the content')).inv.current_status).toBe('ESCALATION_PENDING'));
  it('additional deliverables', async () => expect((await run('I can do it but need to add 2 extra reels')).inv.current_status).toBe('ESCALATION_PENDING'));
  it('multiple fees in one message', async () => {
    const { inv } = await run('I could do ₹11,000 for one reel or ₹18,000 for two reels');
    expect(inv.current_status).toBe('AWAITING_CLARIFICATION');
    expect(inv.final_agreed_fee).toBeNull();
  });
  it('ambiguous acceptance', async () => expect((await run('Sounds great, let us connect!')).inv.current_status).toBe('AWAITING_CLARIFICATION'));
  it('an AI-produced fixture can never push a fee above max', async () => {
    const evil = { intent: 'ACCEPTANCE', requested_fee: null, accepted_fee: 900000, currency: 'INR', explicit_acceptance: true, special_requests: [], opt_out_detected: false, clarification_required: false, confidence: 100, explanation: '', evidence_spans: [] };
    const { inv } = await run('I accept 900000', { classification: evil });
    expect(inv.final_agreed_fee ?? 0).toBeLessThanOrEqual(1200000);
    expect(inv.current_status).toBe('NEGOTIATING'); // countered at max, never confirmed above it
  });
});
