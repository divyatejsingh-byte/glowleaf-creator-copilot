import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as evaluate } from '@/app/api/evaluate/route';
import { GET as listCampaigns, POST as createCampaign } from '@/app/api/campaigns/route';
import { GET as getCampaign } from '@/app/api/campaigns/[id]/route';
import { POST as launch } from '@/app/api/campaigns/[id]/launch/route';
import { POST as resolveEsc } from '@/app/api/campaigns/[id]/escalations/route';
import { POST as pause } from '@/app/api/campaigns/[id]/pause/route';
import { POST as replies } from '@/app/api/campaigns/[id]/replies/route';
import { GET as ksGet, POST as ksPost } from '@/app/api/kill-switch/route';
import { GET as gmailConnect } from '@/app/api/gmail/connect/route';
import { POST as gmailPoll } from '@/app/api/gmail/poll/route';
import { GET as cron } from '@/app/api/cron/tick/route';
import { CampaignService } from '@/lib/services/campaign-service';
import { MockClassifier } from '@/lib/ai/classifier';
import { MockEmailAdapter } from '@/lib/adapters/email';
import { MemoryStore } from '@/lib/store/memory';
import { getStore, setSimStore, setStore } from '@/lib/store';
import { resetRateLimits } from '@/lib/security';
import { creators, input, invitations } from './helpers';

const KEY = 'test-manager-key';
const url = (p: string) => `http://localhost${p}`;
const j = (p: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  new Request(url(p), { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const get = (p: string, headers: Record<string, string> = {}) => new Request(url(p), { headers });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const mgr = { 'x-api-key': KEY };

let liveId: string;
beforeEach(async () => {
  process.env.MANAGER_API_KEY = KEY;
  process.env.GOOGLE_CLIENT_ID = 'id'; process.env.GOOGLE_CLIENT_SECRET = 'secret'; // lets the (never-called) live adapter be constructed
  setStore(new MemoryStore()); setSimStore(new MemoryStore()); resetRateLimits();
  // A LIVE campaign (mock mail adapter; we only need a record in the live store).
  const live = new CampaignService({ store: getStore(), email: new MockEmailAdapter(), classifier: new MockClassifier(), drafter: null });
  liveId = (await live.createCampaign(input(), { mode: 'live' })).campaign.campaign.id;
});
afterEach(() => { delete process.env.MANAGER_API_KEY; delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; for (const k of ['RATE_LIMIT_HEAVY_PER_MIN', 'MAX_BODY_BYTES', 'MAX_ROWS', 'RATE_LIMIT_AUTHFAIL_PER_MIN', 'CRON_SECRET']) delete process.env[k]; });

describe('public evaluator cannot reach live functionality', () => {
  it('cannot read live campaign data (by id or by listing)', async () => {
    expect((await getCampaign(get(`/api/campaigns/${liveId}`), ctx(liveId))).status).toBe(401);
    expect((await getCampaign(get(`/api/campaigns/${liveId}`, { 'x-api-key': 'wrong' }), ctx(liveId))).status).toBe(401);
    expect((await listCampaigns(get('/api/campaigns'))).status).toBe(401);
    expect((await getCampaign(get(`/api/campaigns/${liveId}`, mgr), ctx(liveId))).status).toBe(200);
    expect((await listCampaigns(get('/api/campaigns', mgr))).status).toBe(200);
  });

  it('cannot launch (send Gmail), resolve escalations, pause or inject replies on a live campaign', async () => {
    expect((await launch(j(`/api/campaigns/${liveId}/launch`, { confirm_live: true }), ctx(liveId))).status).toBe(401);
    expect((await resolveEsc(j(`/api/campaigns/${liveId}/escalations`, { invite_id: 'INV-001', decision: 'APPROVE' }), ctx(liveId))).status).toBe(401);
    expect((await pause(j(`/api/campaigns/${liveId}/pause`, { paused: true }), ctx(liveId))).status).toBe(401);
    expect((await replies(j(`/api/campaigns/${liveId}/replies`, { invite_id: 'INV-001', body: 'I accept' }), ctx(liveId))).status).toBe(401);
    expect((await getStore().getCampaign(liveId))!.invitations.every((i) => i.current_status === 'READY')).toBe(true);
  });

  it('cannot create or launch a live campaign, cannot touch Gmail connect/poll/cron', async () => {
    expect((await createCampaign(j('/api/campaigns', { mode: 'live', creators, invitations, launch: true, confirm_live: true }))).status).toBe(401);
    expect((await gmailConnect(get('/api/gmail/connect'))).status).toBe(401);
    expect((await gmailPoll(j('/api/gmail/poll', {}))).status).toBe(401);
    process.env.CRON_SECRET = 's3cret';
    expect((await cron(get('/api/cron/tick'))).status).toBe(401);
    expect((await cron(get('/api/cron/tick', { authorization: 'Bearer wrong' }))).status).toBe(401);
    expect((await getStore().listCampaigns()).length).toBe(1); // only the pre-seeded one
  });

  it('cannot pause/resume LIVE automation; can only flip the sandbox switch; live details are hidden', async () => {
    expect((await ksPost(j('/api/kill-switch', { paused: true, reason: 'x' }))).status).toBe(401);
    expect((await ksPost(j('/api/kill-switch?scope=live', { paused: true, reason: 'x' }))).status).toBe(401);
    expect((await ksPost(j('/api/kill-switch?scope=simulated', { paused: true, reason: 'sandbox drill' }))).status).toBe(200);
    expect((await ksPost(j('/api/kill-switch?scope=simulated', { paused: false, reason: 'done' }))).status).toBe(200);
    expect(await (await ksGet(get('/api/kill-switch'))).json()).toEqual({ scope: 'live', state: { paused: false } }); // no who/why
    const asMgr = await (await ksGet(get('/api/kill-switch', mgr))).json();
    expect(asMgr.log).toBeDefined();
    expect((await ksPost(j('/api/kill-switch', { paused: true, reason: 'maintenance' }, mgr))).status).toBe(200);
    expect((await new CampaignService({ store: getStore(), email: new MockEmailAdapter(), classifier: new MockClassifier(), drafter: null }).killSwitch()).paused).toBe(true);
  });

  it('public evaluator still works fully while manager auth is configured', async () => {
    const r = await evaluate(j('/api/evaluate', { creators, invitations, replies: [{ invite_id: 'INV-001', body: 'I accept' }] }));
    expect(r.status).toBe(200);
    const body = await r.json();
    // ...and can drive its own simulated campaign step-wise without credentials
    expect((await getCampaign(get(`/api/campaigns/${body.campaign_id}`), ctx(body.campaign_id))).status).toBe(200);
    // but the sandbox campaign id gives no access to live ones
    expect((await getCampaign(get(`/api/campaigns/${liveId}`), ctx(liveId))).status).toBe(401);
  });

  it('no route can change approved fee limits; secrets are not referenced by client code', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const f of walk('src/app/api')) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/max_approved_fee\s*=|standard_fee\s*=|\.max_fee\s*=/);
    }
    for (const f of walk('src/components')) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/process\.env|SERVICE_ROLE|ANTHROPIC|LANGFUSE|MANAGER_API_KEY|GOOGLE_CLIENT_SECRET/);
    }
    expect(readFileSync('src/app/page.tsx', 'utf8')).not.toMatch(/process\.env/);
  });

  it('error responses never leak internals', async () => {
    const res = await evaluate(new Request(url('/api/evaluate'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toMatch(/at .*\(|node_modules|stack/i);
  });
});

describe('abuse controls', () => {
  it('rate limits heavy public endpoints (429)', async () => {
    process.env.RATE_LIMIT_HEAVY_PER_MIN = '3';
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await evaluate(j('/api/evaluate', { creators, invitations }, { 'x-forwarded-for': '9.9.9.9' }))).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    // a different client is unaffected
    expect((await evaluate(j('/api/evaluate', { creators, invitations }, { 'x-forwarded-for': '8.8.8.8' }))).status).toBe(200);
  });

  it('rejects oversized bodies (413) by header and by actual content', async () => {
    process.env.MAX_BODY_BYTES = '2000';
    const big = { creators, invitations, pad: 'x'.repeat(5000) };
    expect((await evaluate(new Request(url('/api/evaluate'), { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '999999' }, body: '{}' }))).status).toBe(413);
    expect((await evaluate(j('/api/evaluate', big))).status).toBe(413);
  });

  it('rejects too many rows (413)', async () => {
    process.env.MAX_ROWS = '1';
    expect((await evaluate(j('/api/evaluate', { creators, invitations }))).status).toBe(413);
  });

  it('locks out a client that keeps failing manager auth', async () => {
    process.env.RATE_LIMIT_AUTHFAIL_PER_MIN = '3';
    const h = { 'x-forwarded-for': '7.7.7.7', 'x-api-key': 'guess' };
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await listCampaigns(get('/api/campaigns', h))).status);
    expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
    expect(codes.slice(3)).toEqual([429, 429]);
    // even the right key is refused while locked out; another client is fine
    expect((await listCampaigns(get('/api/campaigns', { ...mgr, 'x-forwarded-for': '7.7.7.7' }))).status).toBe(429);
    expect((await listCampaigns(get('/api/campaigns', { ...mgr, 'x-forwarded-for': '6.6.6.6' }))).status).toBe(200);
  });

  it('live endpoints are closed (not open) when no manager auth is configured at all', async () => {
    delete process.env.MANAGER_API_KEY;
    expect((await getCampaign(get(`/api/campaigns/${liveId}`), ctx(liveId))).status).toBe(401);
    expect((await ksPost(j('/api/kill-switch', { paused: true, reason: 'x' }))).status).toBe(401);
  });
});
