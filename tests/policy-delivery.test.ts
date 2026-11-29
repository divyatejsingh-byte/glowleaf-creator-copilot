import { describe, expect, it, vi } from 'vitest';
import { DeliveryUncertainError } from '@/lib/adapters/email/errors';
import type { EmailAdapter } from '@/lib/adapters/email';
import { CampaignService } from '@/lib/services/campaign-service';
import { MockClassifier } from '@/lib/ai/classifier';
import { MemoryStore } from '@/lib/store/memory';
import { creators, fresh, input, invitations } from './helpers';
import type { EscalationPolicy } from '@/lib/types';

async function scenario(policy: EscalationPolicy) {
  const { svc } = fresh();
  const r = await svc.createCampaign(input(), { mode: 'evaluation', escalationPolicy: policy });
  const id = r.campaign.campaign.id;
  await svc.launch(id);
  await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I need exclusivity for 3 months' });
  await svc.ingestInbound(id, { invite_id: 'INV-002', body: 'No thanks' });
  return { svc, id };
}

describe('escalation policy', () => {
  it('A (report_as_escalated, DEFAULT): unresolved escalation counts as final and the report goes out', async () => {
    const { svc, id } = await scenario('report_as_escalated');
    const s = await svc.mustLoad(id);
    expect(s.campaign.campaign_status).toBe('COMPLETED');
    expect(s.invitations[0].current_status).toBe('ESCALATED');
    expect(s.messages.find((m) => m.message_reference === 'MANAGER_SUMMARY')?.body).toBe('INV-001 | ESCALATED |\nINV-002 | DECLINED |');
  });

  it('B (block_until_resolved): no report while an escalation is unresolved; report after the manager resolves', async () => {
    const { svc, id } = await scenario('block_until_resolved');
    let s = await svc.mustLoad(id);
    expect(s.campaign.campaign_status).toBe('RUNNING');
    expect(s.invitations[0].current_status).toBe('ESCALATION_PENDING'); // intermediate state is never presented as final
    expect(s.messages.some((m) => m.message_reference === 'MANAGER_SUMMARY')).toBe(false);
    await svc.resolveEscalation(id, { invite_id: 'INV-001' }, 'REJECT', 'no exclusivity', 'mgr');
    s = await svc.mustLoad(id);
    expect(s.campaign.campaign_status).toBe('COMPLETED');
    expect(s.messages.find((m) => m.message_reference === 'MANAGER_SUMMARY')?.body).toBe('INV-001 | DECLINED |\nINV-002 | DECLINED |');
  });

  it('B: HANDLE_MANUALLY yields ESCALATED in the final report', async () => {
    const { svc, id } = await scenario('block_until_resolved');
    await svc.resolveEscalation(id, { invite_id: 'INV-001' }, 'HANDLE_MANUALLY', undefined, 'mgr');
    expect((await svc.mustLoad(id)).messages.find((m) => m.message_reference === 'MANAGER_SUMMARY')?.body).toBe('INV-001 | ESCALATED |\nINV-002 | DECLINED |');
  });

  it('default policy is A; ESCALATION_POLICY / legacy ESCALATION_MARKS_FINAL=false select B; stored per campaign', async () => {
    const { svc } = fresh();
    expect((await svc.createCampaign(input(), { mode: 'evaluation' })).campaign.campaign.escalation_policy).toBe('report_as_escalated');
    process.env.ESCALATION_MARKS_FINAL = 'false';
    expect((await svc.createCampaign(input(), { mode: 'evaluation' })).campaign.campaign.escalation_policy).toBe('block_until_resolved');
    delete process.env.ESCALATION_MARKS_FINAL;
    process.env.ESCALATION_POLICY = 'block_until_resolved';
    expect((await svc.createCampaign(input(), { mode: 'evaluation' })).campaign.campaign.escalation_policy).toBe('block_until_resolved');
    delete process.env.ESCALATION_POLICY;
  });
});

/** Adapter whose behaviour per call is scripted. */
function scripted(plan: (call: number, e: { subject: string }) => 'ok' | 'fail' | 'uncertain') {
  let n = 0;
  const sent: string[] = [];
  const find = vi.fn<NonNullable<EmailAdapter['findSent']>>(async () => null);
  const adapter: EmailAdapter = {
    name: 'mock',
    send: vi.fn(async (e) => {
      const o = plan(++n, e);
      if (o === 'fail') throw new Error('HTTP 400 rejected');
      if (o === 'uncertain') throw new DeliveryUncertainError('timeout after request');
      sent.push(e.subject);
      return { messageId: `m${n}`, threadId: `t${n}` };
    }),
    findSent: find,
  };
  return { adapter, sent, find };
}
const svcWith = (adapter: EmailAdapter) => new CampaignService({ store: new MemoryStore(), email: adapter, classifier: new MockClassifier(), drafter: null });
const T = { reminder_after_ms: 1000, no_response_after_reminder_ms: 1000 };

describe('uncertain / failed delivery', () => {
  it('uncertain outcome is NEVER blindly retried; reconcile "found" completes the transition exactly once', async () => {
    // call1,2 = invitations; call3 = CONFIRMATION -> uncertain
    const { adapter, sent, find } = scripted((n) => (n === 3 ? 'uncertain' : 'ok'));
    const svc = svcWith(adapter);
    const id = (await svc.createCampaign(input(), { mode: 'evaluation', timing: T })).campaign.campaign.id;
    await svc.launch(id);
    await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept' });
    let s = await svc.mustLoad(id);
    expect(s.invitations[0].current_status).toBe('AWAITING_REPLY'); // not CONFIRMED on an unknown outcome
    expect(s.messages.some((m) => m.processing_status === 'UNCERTAIN')).toBe(true);
    expect(s.messages.find((m) => m.direction === 'INBOUND')?.processing_status).toBe('DEFERRED');

    // Several ticks while the provider still can't find it (inside grace): zero additional send attempts.
    for (let i = 1; i <= 3; i++) await svc.tick(id, new Date(Date.now() + i * 10));
    expect(adapter.send).toHaveBeenCalledTimes(3);
    expect(find).toHaveBeenCalled();

    // Provider now shows the email was actually sent.
    find.mockResolvedValue({ messageId: 'gm-real', threadId: 'gt-real' });
    await svc.tick(id, new Date(Date.now() + 100));
    s = await svc.mustLoad(id);
    expect(s.invitations[0].current_status).toBe('CONFIRMED');
    expect(adapter.send).toHaveBeenCalledTimes(3); // still no resend
    expect(sent.filter((x) => x.includes('Confirmed'))).toHaveLength(0); // the (lost-ack) email was the one counted as delivered by reconciliation
    expect(s.messages.filter((m) => m.message_reference === 'CONFIRMATION')).toHaveLength(1);
    expect(s.audit.some((a) => a.action === 'DELIVERY_RECONCILED_SENT')).toBe(true);
  });

  it('reconcile "not found" after the grace period releases the key and retries exactly once', async () => {
    process.env.RECONCILE_GRACE_MS = '50';
    try {
      const { adapter, find } = scripted((n) => (n === 3 ? 'uncertain' : 'ok'));
      const svc = svcWith(adapter);
      const id = (await svc.createCampaign(input(), { mode: 'evaluation', timing: { reminder_after_ms: 1e12, no_response_after_reminder_ms: 1e12 } })).campaign.campaign.id;
      await svc.launch(id);
      await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept' });
      find.mockResolvedValue(null);
      await svc.tick(id, new Date(Date.now() + 10_000));
      const s = await svc.mustLoad(id);
      expect(s.invitations[0].current_status).toBe('CONFIRMED');
      expect(adapter.send).toHaveBeenCalledTimes(4); // 2 invites + 1 uncertain + exactly 1 retry
      expect(s.audit.some((a) => a.action === 'DELIVERY_RECONCILED_NOT_SENT')).toBe(true);
    } finally { delete process.env.RECONCILE_GRACE_MS; }
  });

  it('without a provider lookup the uncertain send stays blocked (manual review) instead of retrying', async () => {
    const { adapter } = scripted((n) => (n === 3 ? 'uncertain' : 'ok'));
    delete adapter.findSent;
    const svc = svcWith(adapter);
    const id = (await svc.createCampaign(input(), { mode: 'evaluation', timing: T })).campaign.campaign.id;
    await svc.launch(id);
    await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept' });
    await svc.tick(id, new Date(Date.now() + 1e9));
    const subjects = (adapter.send as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as { subject: string }).subject);
    expect(subjects.filter((x) => x.includes('Confirmed'))).toHaveLength(1); // the single uncertain attempt, never retried
    expect(subjects.filter((x) => x.startsWith('[INV-001]') && x.includes('Reminder'))).toHaveLength(0); // no nagging a creator who replied
  });

  it('a definite send failure keeps the creator reply queued and retries it on the next tick (reply never lost)', async () => {
    const { adapter } = scripted((n) => (n === 3 ? 'fail' : 'ok'));
    const svc = svcWith(adapter);
    const id = (await svc.createCampaign(input(), { mode: 'evaluation', timing: { reminder_after_ms: 1e12, no_response_after_reminder_ms: 1e12 } })).campaign.campaign.id;
    await svc.launch(id);
    await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept' });
    expect((await svc.mustLoad(id)).invitations[0].current_status).toBe('AWAITING_REPLY');
    await svc.tick(id, new Date(Date.now() + 10));
    expect((await svc.mustLoad(id)).invitations[0].current_status).toBe('CONFIRMED');
    expect((await svc.mustLoad(id)).messages.filter((m) => m.message_reference === 'CONFIRMATION' && m.processing_status === 'SENT')).toHaveLength(1);
  });

  it('three consecutive delivery failures stop the campaign (kill criterion)', async () => {
    const { adapter } = scripted(() => 'fail');
    const svc = svcWith(adapter);
    const three = { creators: [...creators, { ...creators[0], creator_id: 'C3', email: 'c3@x.test' }], invitations: [...invitations, { ...invitations[0], invite_id: 'INV-003', creator_id: 'C3' }, { ...invitations[0], invite_id: 'INV-004', creator_id: 'C3' }] };
    const id = (await svc.createCampaign(input(three.creators, three.invitations), { mode: 'evaluation' })).campaign.campaign.id;
    await svc.launch(id);
    const s = await svc.mustLoad(id);
    expect(s.campaign.campaign_status).toBe('STOPPED');
    expect(adapter.send).toHaveBeenCalledTimes(3);
  });
});

describe('database unavailable', () => {
  class DownStore extends MemoryStore {
    down = false;
    async claimKey(p: string, e: string): Promise<boolean> { if (this.down) throw new Error('db unavailable'); return super.claimKey(p, e); }
  }
  it('if the idempotency store is down, nothing is sent (fail closed)', async () => {
    const send = vi.fn(async () => ({ messageId: 'm', threadId: 't' }));
    const store = new DownStore();
    const svc = new CampaignService({ store, email: { name: 'mock', send }, classifier: new MockClassifier(), drafter: null });
    const id = (await svc.createCampaign(input(), { mode: 'evaluation' })).campaign.campaign.id;
    store.down = true;
    await expect(svc.launch(id)).rejects.toThrow(/db unavailable/);
    expect(send).not.toHaveBeenCalled();
    store.down = false;
    await svc.launch(id);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('if persistence fails AFTER sending, a retry does not duplicate emails (state may lag; keys prevent resend)', async () => {
    const send = vi.fn(async () => ({ messageId: 'm', threadId: 't' }));
    class SaveFails extends MemoryStore {
      fail = false;
      async saveCampaign(s: Parameters<MemoryStore['saveCampaign']>[0]) { if (this.fail) throw new Error('write failed'); return super.saveCampaign(s); }
    }
    const store = new SaveFails();
    const svc = new CampaignService({ store, email: { name: 'mock', send }, classifier: new MockClassifier(), drafter: null });
    const id = (await svc.createCampaign(input(), { mode: 'evaluation' })).campaign.campaign.id;
    store.fail = true;
    await expect(svc.launch(id)).rejects.toThrow(/write failed/);
    store.fail = false;
    await svc.launch(id);
    expect(send).toHaveBeenCalledTimes(2); // each invitation emailed exactly once overall
  });
});
