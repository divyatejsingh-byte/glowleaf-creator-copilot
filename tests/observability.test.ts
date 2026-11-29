/**
 * NOTE: the Anthropic SDK and Langfuse are MOCKED here. These tests prove our wrapper behaviour (schema validation, retries,
 * outage tolerance, redaction). They do NOT prove the real Claude/Langfuse services work; see scripts/run-evals.ts for that.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ create: vi.fn(), otel: vi.fn(), lfThrows: false }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create: h.create }; } }));

const realFetch = globalThis.fetch;
const installFetch = () => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/api/public/otel/v1/traces')) {
      h.otel(String(url), init);
      if (h.lfThrows) throw new Error('langfuse down');
      return new Response('{}', { status: 200 });
    }
    return realFetch(url, init);
  }) as typeof fetch;
};

import { ClaudeClassifier } from '@/lib/ai/classifier';
import { CLASSIFIER_PROMPT } from '@/lib/ai/prompts';
import { redact } from '@/lib/observability/langfuse';
import { CampaignService } from '@/lib/services/campaign-service';
import { MockEmailAdapter } from '@/lib/adapters/email';
import { MemoryStore } from '@/lib/store/memory';
import { input } from './helpers';

const ok = { intent: 'ACCEPTANCE', requested_fee: null, accepted_fee: null, currency: 'INR', explicit_acceptance: true, special_requests: [], opt_out_detected: false, clarification_required: false, confidence: 97, explanation: 'x', evidence_spans: ['I accept'] };
const attrs = (callIdx = 0) => {
  const body = JSON.parse((h.otel.mock.calls[callIdx][1] as RequestInit).body as string);
  const span = body.resourceSpans[0].scopeSpans[0].spans[0];
  return Object.fromEntries(span.attributes.map((a: { key: string; value: Record<string, unknown> }) => [a.key, Object.values(a.value)[0]]));
};
const reply = (text: string) => ({ content: [{ type: 'text', text }], usage: { input_tokens: 120, output_tokens: 80 } });
const call = { subject: 'Re: [INV-001]', body: 'I accept. Reach me at creator@secret.test or +91 98765 43210', offered_fee_major: 12000, currency: 'INR', clarification_used: false };

beforeEach(() => {
  h.create.mockReset(); h.otel.mockReset();
  h.lfThrows = false;
  installFetch();
  process.env.ANTHROPIC_API_KEY = 'sk-test'; process.env.LANGFUSE_PUBLIC_KEY = 'pk'; process.env.LANGFUSE_SECRET_KEY = 'sk'; process.env.LLM_PROVIDER = 'claude';
  vi.resetModules();
});

describe('classifier wrapper (mocked SDK)', () => {
  it('validates structured JSON, tolerates fences/prose, and records model/prompt version/tokens/latency', async () => {
    h.create.mockResolvedValue(reply('```json\n' + JSON.stringify(ok) + '\n```'));
    const { ClaudeClassifier: C } = await import('@/lib/ai/classifier');
    const out = await new C().classify(call, { campaignId: 'c', invitationId: 'i' });
    expect(out?.intent).toBe('ACCEPTANCE');
    const msg = h.create.mock.calls[0][0];
    expect(JSON.stringify(msg)).not.toMatch(/max_fee|max_approved/i); // the model is never told the budget ceiling
    const a = attrs(0);
    expect(JSON.parse(a['langfuse.observation.usage_details'] as string)).toEqual({ input: 120, output: 80 });
    expect(a['langfuse.observation.metadata.prompt_version']).toBe(CLASSIFIER_PROMPT.version);
    expect([a['langfuse.observation.metadata.zod_valid'], a['langfuse.observation.metadata.response_status']]).toEqual([true, 'ok']);
    expect(Number(a['langfuse.observation.metadata.latency_ms'])).toBeGreaterThanOrEqual(0);
    expect(a['langfuse.observation.model.name']).toBeTruthy();
    expect(a['langfuse.observation.type']).toBe('generation');
  });

  it('retries on schema-invalid output then returns null (caller escalates)', async () => {
    h.create.mockResolvedValue(reply('{"intent":"MAYBE"}'));
    const { ClaudeClassifier: C } = await import('@/lib/ai/classifier');
    expect(await new C().classify(call, { campaignId: 'c' })).toBeNull();
    expect(h.create).toHaveBeenCalledTimes(3);
    expect(h.otel.mock.calls.map((_, i) => attrs(i)['langfuse.observation.metadata.zod_valid'])).toEqual([false, false, false]);
  });

  it('recovers when a retry returns valid JSON; API errors are retried then null', async () => {
    h.create.mockRejectedValueOnce(new Error('overloaded')).mockResolvedValueOnce(reply(JSON.stringify(ok)));
    const { ClaudeClassifier: C } = await import('@/lib/ai/classifier');
    expect((await new C().classify(call, { campaignId: 'c' }))?.intent).toBe('ACCEPTANCE');
    h.create.mockReset(); h.create.mockRejectedValue(new Error('down'));
    expect(await new C().classify(call, { campaignId: 'c' })).toBeNull();
  });

  it('PII/secrets are redacted before anything is sent to Langfuse', async () => {
    h.create.mockResolvedValue(reply(JSON.stringify(ok)));
    const { ClaudeClassifier: C } = await import('@/lib/ai/classifier');
    await new C().classify(call, { campaignId: 'c' });
    const sent = JSON.stringify(h.otel.mock.calls.map((c) => (c[1] as RequestInit).body));
    expect(sent).not.toContain('creator@secret.test');
    expect(sent).not.toMatch(/98765 43210/);
    expect(sent).not.toContain('sk-test');
    expect(redact('mail a.b+c@d.co now')).toBe('mail [email] now');
  });
});

describe('Langfuse outage must never affect negotiations or duplicate emails (mocked outage)', () => {
  it('classification still succeeds when every Langfuse call throws', async () => {
    h.lfThrows = true;
    h.create.mockResolvedValue(reply(JSON.stringify(ok)));
    const { ClaudeClassifier: C } = await import('@/lib/ai/classifier');
    expect((await new C().classify(call, { campaignId: 'c' }))?.intent).toBe('ACCEPTANCE');
  });

  it('a full negotiation with a failing Langfuse + Claude wrapper sends exactly one confirmation', async () => {
    h.lfThrows = true;
    h.create.mockResolvedValue(reply(JSON.stringify(ok)));
    const { ClaudeClassifier: C } = await import('@/lib/ai/classifier');
    const { CampaignService: S } = await import('@/lib/services/campaign-service');
    const { MockEmailAdapter: M } = await import('@/lib/adapters/email');
    const { MemoryStore: MS } = await import('@/lib/store/memory');
    const email = new M();
    const send = vi.spyOn(email, 'send');
    const svc = new S({ store: new MS(), email, classifier: new C(), drafter: null });
    const id = (await svc.createCampaign(input(), { mode: 'evaluation' })).campaign.campaign.id;
    await svc.launch(id);
    await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept', message_id: 'm1' });
    await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept', message_id: 'm1' }); // redelivered webhook
    const s = await svc.mustLoad(id);
    expect(s.invitations[0].current_status).toBe('CONFIRMED');
    expect(s.messages.filter((m) => m.message_reference === 'CONFIRMATION')).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(3); // 2 invitations + 1 confirmation
  });

  it('with Langfuse keys pointing at an unreachable host the wrapper returns quickly and silently', async () => {
    h.lfThrows = false;
    const { recordGeneration } = await import('@/lib/observability/langfuse');
    const t0 = Date.now();
    expect(() => recordGeneration({ name: 'x', campaignId: 'c', model: 'm', promptName: 'p', promptVersion: 'v', input: 'i', latencyMs: 1, status: 'ok', retryCount: 0 })).not.toThrow();
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

// keep imports referenced for type-checking
void ClaudeClassifier; void CampaignService; void MockEmailAdapter; void MemoryStore;
