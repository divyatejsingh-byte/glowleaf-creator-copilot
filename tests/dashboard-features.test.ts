import { describe, expect, it } from 'vitest';
import { GET as stats } from '@/app/api/stats/route';
import { GET as overview } from '@/app/api/overview/route';
import { computeAnalytics, countByFilter, creatorSummary, filterInvites, groupOf, moveSelection } from '@/lib/dashboard-helpers';
import { recordGeneration, takeUsage } from '@/lib/observability/langfuse';
import { processPolledMessages } from '@/lib/services/live';
import { view } from '@/lib/services/view';
import { resetRateLimits } from '@/lib/security';
import { fresh, launched } from './helpers';

const inv = (o: Record<string, unknown>) => ({ invite_id: 'INV-001', creator_name: 'Asha', creator_email: 'asha@x.test', standard_fee: 10000, max_fee: 12000, final_agreed_fee: null, status: 'AWAITING_REPLY', ...o });

describe('creator table helpers', () => {
  it('groups statuses into chips and counts them', () => {
    expect(groupOf('CONFIRMED')).toBe('confirmed');
    expect(groupOf('ESCALATION_PENDING')).toBe('escalated');
    expect(groupOf('OPT_OUT')).toBe('closed');
    expect(groupOf('REMINDER_SENT')).toBe('negotiating');
    const c = countByFilter([inv({ status: 'CONFIRMED' }), inv({ status: 'DECLINED' }), inv({})]);
    expect(c).toEqual({ all: 3, confirmed: 1, negotiating: 1, escalated: 0, closed: 1 });
  });
  it('filters by chip and searches name, id, email and summary', () => {
    const a = inv({ status: 'CONFIRMED', final_agreed_fee: 10000 });
    const b = inv({ invite_id: 'INV-002', creator_name: 'Ben', creator_email: 'ben@x.test' });
    expect(filterInvites([a, b], 'confirmed', '')).toEqual([a]);
    expect(filterInvites([a, b], 'all', 'ben')).toEqual([b]);
    expect(filterInvites([a, b], 'all', 'inv-001')).toEqual([a]);
    expect(filterInvites([a, b], 'all', 'zzz')).toEqual([]);
  });
  it('writes one plain line per status', () => {
    expect(creatorSummary(inv({ status: 'NO_RESPONSE' }))).toContain('closed');
    expect(creatorSummary(inv({ status: 'NEGOTIATING', requested_fee: 20000 }))).toContain('countered once');
    expect(creatorSummary(inv({ status: 'OPT_OUT' }))).not.toContain('—');
  });
  it('moves the selection up and down and stops at the ends', () => {
    const ids = ['a', 'b', 'c'];
    expect(moveSelection(ids, null, 1)).toBe('a');
    expect(moveSelection(ids, null, -1)).toBe('c');
    expect(moveSelection(ids, 'a', -1)).toBe('a');
    expect(moveSelection(ids, 'b', 1)).toBe('c');
    expect(moveSelection(ids, 'c', 1)).toBe('c');
    expect(moveSelection([], null, 1)).toBeNull();
  });
});

describe('analytics', () => {
  it('computes budget, savings, mix and usage across views', () => {
    const v = { total_confirmed_spend: 9000, ai_usage: { total_tokens: 500, cost_usd: 0.002, calls: 2 }, guardrails: { ignored_sender_mismatch: 1 },
      invitations: [inv({ status: 'CONFIRMED', final_agreed_fee: 9000 }), inv({ status: 'DECLINED' }), inv({ status: 'ESCALATED' }), inv({})] };
    const a = computeAnalytics([v]);
    expect(a.budget).toMatchObject({ committed: 9000, ceiling: 48000, saved: 3000, deals: 1, pct: 19 });
    expect(a.mix).toMatchObject({ confirmed: 1, declined: 1, escalated: 1, negotiating: 1, total: 4 });
    expect(a.ai).toMatchObject({ tokens: 500, calls: 2 });
    expect(a.ignoredMismatch).toBe(1);
    expect(computeAnalytics([]).budget.pct).toBe(0);
  });
});

describe('usage tally and view', () => {
  it('records model usage per invitation and clears it once taken', () => {
    recordGeneration({ name: 't', campaignId: 'camp-x', invitationId: 'inv-x', model: 'm', promptName: 'p', promptVersion: '1', inputTokens: 100, outputTokens: 20 } as never);
    const u = takeUsage('camp-x', 'inv-x');
    expect(u).toMatchObject({ input_tokens: 100, output_tokens: 20, total_tokens: 120, calls: 1 });
    expect(takeUsage('camp-x', 'inv-x')).toBeNull();
  });
  it('exposes additive ai_usage and guardrails on the campaign view', async () => {
    const { store, svc } = fresh();
    const id = await launched(svc);
    const v: any = view((await store.getCampaign(id))!);
    expect(v.ai_usage).toMatchObject({ total_tokens: 0, calls: 0 });
    expect(v.guardrails.ignored_sender_mismatch).toBe(0);
  });
});

describe('scan stats and overview routes', () => {
  it('counts an unmatched sender once and serves /api/stats', async () => {
    const { store, svc } = fresh();
    const id = await launched(svc);
    const msg = { messageId: 'm-1', threadId: 't', from: 'stranger@nowhere.test', subject: 'hi', body: 'hello', receivedAt: new Date().toISOString() } as never;
    const first = await processPolledMessages([msg], [id], svc, store);
    expect(first.ignored).toBe(1);
    const again = await processPolledMessages([msg], [id], svc, store);
    expect(again.ignored).toBe(0);
    resetRateLimits();
    const j = await (await stats(new Request('http://x/api/stats'))).json();
    expect(j.ignored_unmatched).toBe(0);
    expect(j.last_scan_at).toBeNull();
    expect(typeof j.server_time).toBe('string');
  });
  it('returns the combined overview with a limit', async () => {
    const { svc } = fresh();
    await launched(svc);
    resetRateLimits();
    const j = await (await overview(new Request('http://x/api/overview?limit=5'))).json();
    expect(j.campaigns.length).toBeGreaterThanOrEqual(1);
    expect(j.stats).toHaveProperty('ignored_unmatched');
  });
});
