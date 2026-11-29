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

const url = (p: string) => `http://localhost${p}`;
const j = (p: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  new Request(url(p), { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const get = (p: string, headers: Record<string, string> = {}) => new Request(url(p), { headers });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let liveId: string;
beforeEach(async () => {
  process.env.GOOGLE_CLIENT_ID = 'id'; process.env.GOOGLE_CLIENT_SECRET = 'secret'; // lets the (never-called-here) live adapter be constructed
  setStore(new MemoryStore()); setSimStore(new MemoryStore()); resetRateLimits();
  const live = new CampaignService({ store: getStore(), email: new MockEmailAdapter(), classifier: new MockClassifier(), drafter: null });
  liveId = (await live.createCampaign(input(), { mode: 'live' })).campaign.campaign.id;
});
afterEach(() => {
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'RATE_LIMIT_HEAVY_PER_MIN', 'MAX_BODY_BYTES', 'MAX_ROWS', 'CRON_SECRET']) delete process.env[k];
});

describe('no authentication gate: every feature is directly reachable (no 401 anywhere)', () => {
  it('reads and lists live campaigns without any credentials', async () => {
    const one = await getCampaign(get(`/api/campaigns/${liveId}`), ctx(liveId));
    expect(one.status).toBe(200);
    expect((await one.json()).simulated).toBe(false);
    const all = await listCampaigns(get('/api/campaigns'));
    expect(all.status).toBe(200);
    expect(JSON.stringify(await all.json())).toContain(liveId);
  });

  it('reaches live actions directly: they run their own business rules instead of returning 401', async () => {
    // Launch still needs the explicit confirm_live flag (a safeguard, not authentication).
    const l = await launch(j(`/api/campaigns/${liveId}/launch`, {}), ctx(liveId));
    expect(l.status).toBe(409);
    expect((await l.json()).error).toMatch(/confirm/i);
    expect((await resolveEsc(j(`/api/campaigns/${liveId}/escalations`, { invite_id: 'INV-001', decision: 'APPROVE' }), ctx(liveId))).status).toBe(404); // no open escalation
    expect((await replies(j(`/api/campaigns/${liveId}/replies`, { invite_id: 'INV-001', body: 'I accept' }), ctx(liveId))).status).toBe(400); // live replies come from Gmail
    const p = await pause(j(`/api/campaigns/${liveId}/pause`, { paused: true, reason: 'test' }), ctx(liveId));
    expect(p.status).toBe(200);
    expect((await p.json()).status).toBe('PAUSED');
    expect((await getStore().getCampaign(liveId))!.invitations.every((i) => i.current_status === 'READY')).toBe(true); // nothing was sent
  });

  it('Gmail connect and poll work without a key', async () => {
    const c = await gmailConnect(get('/api/gmail/connect'));
    expect(c.status).toBe(200);
    expect((await c.json()).url).toMatch(/^https:\/\/accounts\.google\.com\//);
    const poll = await gmailPoll(j('/api/gmail/poll', {}));
    expect(poll.status).toBe(200); // no RUNNING live campaigns => no network calls
  });

  it('kill switch (live and simulated) is directly usable and fully visible', async () => {
    const on = await ksPost(j('/api/kill-switch?scope=live', { paused: true, reason: 'drill' }));
    expect(on.status).toBe(200);
    const st = await (await ksGet(get('/api/kill-switch?scope=live'))).json();
    expect(st.state).toMatchObject({ paused: true, reason: 'drill' });
    expect(st.log.length).toBeGreaterThan(0);
    expect((await ksPost(j('/api/kill-switch?scope=live', { paused: false, reason: 'done' }))).status).toBe(200);
    expect((await ksPost(j('/api/kill-switch?scope=simulated', { paused: true, reason: 'sandbox drill' }))).status).toBe(200);
    expect((await ksPost(j('/api/kill-switch?scope=simulated', { paused: false, reason: 'done' }))).status).toBe(200);
  });

  it('creating a live campaign needs Gmail credentials on the server, and says so (503), not 401', async () => {
    delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
    const r = await createCampaign(j('/api/campaigns', { mode: 'live', creators, invitations }));
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/Gmail OAuth credentials/);
  });

  it('the cron endpoint is the one internal route that keeps its own shared secret (it is not the manager key)', async () => {
    process.env.CRON_SECRET = 's3cret';
    expect((await cron(get('/api/cron/tick'))).status).toBe(401);
    expect((await cron(get('/api/cron/tick', { authorization: 'Bearer wrong' }))).status).toBe(401);
  });

  it('the evaluator endpoint still refuses mode=live (it is simulation-only by design) and never touches Gmail', async () => {
    const r = await evaluate(j('/api/evaluate', { mode: 'live', creators, invitations }));
    expect(r.status).toBe(400);
    expect((await getStore().listCampaigns()).length).toBe(1); // only the pre-seeded one
  });

  it('public evaluator runs end to end and can drive its own campaign step by step', async () => {
    const r = await evaluate(j('/api/evaluate', { creators, invitations, replies: [{ invite_id: 'INV-001', body: 'I accept' }] }));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect((await getCampaign(get(`/api/campaigns/${body.campaign_id}`), ctx(body.campaign_id))).status).toBe(200);
  });

  it('no manager-key code remains anywhere in source or env template', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const f of [...walk('src'), '.env.example']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/MANAGER_API_KEY|MANAGER_EMAILS|requireManager|x-api-key|glow_key/);
    }
  });

  it('no route can change approved fee limits; client code references no secrets', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    for (const f of walk('src/app/api')) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/max_approved_fee\s*=|standard_fee\s*=|\.max_fee\s*=/);
    }
    for (const f of walk('src/components')) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/process\.env|SERVICE_ROLE|ANTHROPIC|LANGFUSE|GOOGLE_CLIENT_SECRET|GEMINI/);
    }
    expect(readFileSync('src/app/page.tsx', 'utf8')).not.toMatch(/process\.env/);
  });

  it('error responses never leak internals', async () => {
    const res = await evaluate(new Request(url('/api/evaluate'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toMatch(/at .*\(|node_modules|stack/i);
  });
});

describe('abuse controls (these remain)', () => {
  it('rate limits heavy endpoints (429)', async () => {
    process.env.RATE_LIMIT_HEAVY_PER_MIN = '3';
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await evaluate(j('/api/evaluate', { creators, invitations }, { 'x-forwarded-for': '9.9.9.9' }))).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    expect((await evaluate(j('/api/evaluate', { creators, invitations }, { 'x-forwarded-for': '8.8.8.8' }))).status).toBe(200); // other clients unaffected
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
});
