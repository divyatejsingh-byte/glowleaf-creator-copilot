import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Any use of the real Gmail adapter during these tests is a FAILURE.
const gmail = vi.hoisted(() => ({ ctor: vi.fn(), send: vi.fn(), poll: vi.fn() }));
vi.mock('@/lib/adapters/email/gmail', async (orig) => {
  const actual = await orig<typeof import('@/lib/adapters/email/gmail')>();
  class GmailAdapter {
    readonly name = 'gmail';
    constructor() { gmail.ctor(); throw new Error('GmailAdapter must not be constructed in evaluation mode'); }
    send = gmail.send;
    poll = gmail.poll;
  }
  return { ...actual, GmailAdapter };
});

import { POST as evaluate } from '@/app/api/evaluate/route';
import { POST as demo } from '@/app/api/demo/route';
import { POST as createCampaign } from '@/app/api/campaigns/route';
import { CampaignService, depsFor } from '@/lib/services/campaign-service';
import { MemoryStore } from '@/lib/store/memory';
import { getSimStore, getStore, setSimStore, setStore } from '@/lib/store';
import { resetRateLimits } from '@/lib/security';
import { creators, input, invitations } from './helpers';

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  setStore(new MemoryStore());
  setSimStore(new MemoryStore());
  resetRateLimits();
  gmail.ctor.mockClear(); gmail.send.mockClear(); gmail.poll.mockClear();
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK CALL FORBIDDEN IN EVALUATION MODE'));
  process.env.GOOGLE_CLIENT_ID = 'x'; process.env.GOOGLE_CLIENT_SECRET = 'y'; // even when Gmail "is configured"
});
afterEach(() => {
  fetchSpy.mockRestore();
  delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; delete process.env.GMAIL_REFRESH_TOKEN;
});

const noExternalCalls = () => {
  expect(gmail.ctor).not.toHaveBeenCalled();
  expect(gmail.send).not.toHaveBeenCalled();
  expect(gmail.poll).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
};

describe('evaluation mode isolation', () => {
  it('full evaluation run (replies, escalation, report) makes zero Gmail / network calls', async () => {
    const res = await evaluate(post('/api/evaluate', {
      creators, invitations,
      replies: [{ invite_id: 'INV-001', body: 'I need exclusivity' }, { invite_id: 'INV-002', body: 'Please do not email me again' }],
    }));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.simulated).toBe(true);
    expect(j.summary_email.subject).toBe('Creator outreach summary'); // manager notification is simulated too
    expect(j.outbox.length).toBeGreaterThan(2);
    noExternalCalls();
  });

  it('demo run makes zero Gmail / network calls', async () => {
    expect((await demo(post('/api/demo', {}))).status).toBe(200);
    noExternalCalls();
  });

  it('invalid JSON input: validation errors, no creator emailed, no Gmail', async () => {
    const res = await evaluate(post('/api/evaluate', { creators, invitations: [{ ...invitations[0] }, { ...invitations[1], creator_id: 'NOPE' }] }));
    expect(res.status).toBe(422);
    const j = await res.json();
    expect(j.status).toBe('VALIDATION_FAILED');
    expect(j.emails_sent_to_creators).toBe(0);
    expect(j.errors.some((e: { code: string }) => e.code === 'UNKNOWN_CREATOR')).toBe(true);
    // only a (simulated) manager notice exists; never a creator email
    expect(j.outbox.every((m: { to: string }) => m.to === 'mgr@glowleaf.test')).toBe(true);
    noExternalCalls();
  });

  it('invalid .xlsx workbook: validation errors, no email to creators, no Gmail', async () => {
    const wb = new ExcelJS.Workbook();
    const c = wb.addWorksheet('Creators');
    c.addRow(['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee']);
    c.addRow(['C001', 'A', 'not-an-email', 'x', 5000, 1000]);
    const i = wb.addWorksheet('Invitations');
    i.addRow(['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email']);
    i.addRow(['INV-001', 'C001', 'Glow', 'reel', '2099-01-01', 'mgr@glowleaf.test']);
    const fd = new FormData();
    fd.set('file', new File([Buffer.from(await wb.xlsx.writeBuffer())], 'bad.xlsx'));
    const res = await evaluate(new Request('http://localhost/api/evaluate', { method: 'POST', body: fd }));
    expect(res.status).toBe(422);
    const j = await res.json();
    expect(j.errors.map((e: { code: string }) => e.code)).toEqual(expect.arrayContaining(['INVALID_CREATOR_EMAIL', 'FEE_STRUCTURE']));
    expect(j.outbox.every((m: { to: string }) => m.to !== 'not-an-email')).toBe(true);
    noExternalCalls();
  });

  it('refuses mode=live on the public evaluation endpoint', async () => {
    const res = await evaluate(post('/api/evaluate', { mode: 'live', creators, invitations }));
    expect(res.status).toBe(400);
    expect(await getStore().listCampaigns()).toHaveLength(0);
    noExternalCalls();
  });

  it('even if a simulated campaign is wired to a Gmail-named adapter, the send is refused', async () => {
    const send = vi.fn();
    const store = new MemoryStore();
    const svc = new CampaignService({ store, email: { name: 'gmail', send } as never, classifier: { classify: async () => null }, drafter: null });
    const r = await svc.createCampaign(input(), { mode: 'evaluation' });
    await expect(svc.launch(r.campaign.campaign.id)).rejects.toThrow(/SAFETY/);
    expect(send).not.toHaveBeenCalled();
  });

  it('simulated data never lands in the live store, and live data never in the sim store', async () => {
    await evaluate(post('/api/evaluate', { creators, invitations }));
    expect(await getStore().listCampaigns()).toHaveLength(0);
    expect((await getSimStore().listCampaigns()).length).toBe(1);

    const live = new CampaignService({ ...depsFor('evaluation'), store: getStore() });
    const r = await live.createCampaign(input(), { mode: 'live' });
    expect((await getSimStore().getCampaign(r.campaign.campaign.id))).toBeNull();
  });

  it('evaluation kill switch and live kill switch are independent', async () => {
    await new CampaignService(depsFor('evaluation')).setKillSwitch(true, 'x', 'sim drill');
    const liveSvc = new CampaignService({ ...depsFor('evaluation'), store: getStore() }); // live store, mock mail (never build a real live adapter here)
    expect((await liveSvc.killSwitch()).paused).toBe(false);
    await new CampaignService(depsFor('evaluation')).setKillSwitch(false, 'x', 'done');
  });

  it('POST /api/campaigns with mode=evaluation never touches Gmail either', async () => {
    const res = await createCampaign(post('/api/campaigns', { mode: 'evaluation', creators, invitations, launch: true }));
    expect(res.status).toBe(201);
    noExternalCalls();
  });
});
