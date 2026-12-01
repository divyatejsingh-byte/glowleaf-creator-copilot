/**
 * Langfuse tracing over OpenTelemetry (OTLP/HTTP JSON). Langfuse Cloud removed its legacy v3 ingestion/read APIs
 * (Nov 2026), so the old `langfuse` SDK silently produces no data; OTLP is the supported path.
 *
 * Observability must NEVER block or alter business flow: sends are fire-and-forget with a short timeout,
 * every error is swallowed, and PII is redacted before anything leaves the process.
 */
import { randomBytes } from 'node:crypto';

const cfg = () => {
  const { LANGFUSE_PUBLIC_KEY: pk, LANGFUSE_SECRET_KEY: sk, LANGFUSE_BASE_URL } = process.env;
  return pk && sk ? { pk, sk, base: (LANGFUSE_BASE_URL || 'https://cloud.langfuse.com').replace(/\/$/, '') } : null;
};

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<!\d)(?:\+?\d[\s-]?){9,13}(?!\d)/g;
export const redact = (s: string) => s.replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[phone]');

/** Rough defaults (USD per million tokens); override via env. Marked as estimates. */
export function estimateCostUsd(inTok: number, outTok: number) {
  const inRate = Number(process.env.LLM_COST_IN_PER_MTOK ?? 0.3);
  const outRate = Number(process.env.LLM_COST_OUT_PER_MTOK ?? 2.5);
  return (inTok * inRate + outTok * outRate) / 1_000_000;
}

export interface GenerationRecord {
  name: string;
  campaignId: string;
  invitationId?: string;
  model: string;
  promptName: string;
  promptVersion: string;
  input: string;
  output?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  status: 'ok' | 'error' | 'invalid';
  zodValid?: boolean;
  retryCount: number;
  failureReason?: string;
  classification?: string;
}

type Attr = { key: string; value: { stringValue?: string; intValue?: string; doubleValue?: number; boolValue?: boolean; arrayValue?: { values: { stringValue: string }[] } } };
const s = (key: string, v: string): Attr => ({ key, value: { stringValue: v } });
const n = (key: string, v: number): Attr => ({ key, value: Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } });
const b = (key: string, v: boolean): Attr => ({ key, value: { boolValue: v } });

const pending = new Set<Promise<unknown>>();

/** In-process tally of model usage per (campaign, invitation), drained by the service into audit metadata. */
export interface UsageTally { input_tokens: number; output_tokens: number; total_tokens: number; cost_usd: number; calls: number }
const tally = new Map<string, UsageTally>();
const tallyKey = (campaignId: string, invitationId?: string) => `${campaignId}:${invitationId ?? ''}`;

function addUsage(g: GenerationRecord) {
  const k = tallyKey(g.campaignId, g.invitationId);
  const t = tally.get(k) ?? { input_tokens: 0, output_tokens: 0, total_tokens: 0, cost_usd: 0, calls: 0 };
  t.input_tokens += g.inputTokens ?? 0;
  t.output_tokens += g.outputTokens ?? 0;
  t.total_tokens = t.input_tokens + t.output_tokens;
  t.cost_usd += estimateCostUsd(g.inputTokens ?? 0, g.outputTokens ?? 0);
  t.calls += 1;
  tally.set(k, t);
}

/** Returns and clears the usage recorded since the last call for this campaign and invitation; null if no model call happened. */
export function takeUsage(campaignId: string, invitationId?: string): UsageTally | null {
  const k = tallyKey(campaignId, invitationId);
  const t = tally.get(k) ?? null;
  tally.delete(k);
  return t;
}

export function recordGeneration(g: GenerationRecord): string | null {
  try { addUsage(g); } catch { /* never block */ }
  try {
    const c = cfg();
    if (!c) return null;
    const traceId = randomBytes(16).toString('hex');
    const endMs = Date.now();
    const toNs = (ms: number) => String(BigInt(Math.round(ms)) * 1_000_000n);
    const attributes: Attr[] = [
      s('langfuse.trace.name', g.name),
      s('langfuse.session.id', g.campaignId),
      { key: 'langfuse.trace.tags', value: { arrayValue: { values: [{ stringValue: g.promptName }, { stringValue: g.promptVersion }] } } },
      s('langfuse.observation.type', 'generation'),
      s('langfuse.observation.model.name', g.model),
      s('langfuse.observation.input', redact(g.input)),
      s('langfuse.observation.level', g.status === 'ok' ? 'DEFAULT' : 'ERROR'),
      s('langfuse.observation.usage_details', JSON.stringify({ input: g.inputTokens ?? 0, output: g.outputTokens ?? 0 })),
      s('langfuse.observation.metadata.campaign_id', g.campaignId),
      s('langfuse.observation.metadata.invitation_id', g.invitationId ?? ''),
      s('langfuse.observation.metadata.prompt_name', g.promptName),
      s('langfuse.observation.metadata.prompt_version', g.promptVersion),
      n('langfuse.observation.metadata.latency_ms', g.latencyMs),
      n('langfuse.observation.metadata.retry_count', g.retryCount),
      s('langfuse.observation.metadata.response_status', g.status),
      b('langfuse.observation.metadata.zod_valid', g.zodValid ?? false),
      s('langfuse.observation.metadata.classification', g.classification ?? ''),
      n('langfuse.observation.metadata.estimated_cost_usd', estimateCostUsd(g.inputTokens ?? 0, g.outputTokens ?? 0)),
    ];
    if (g.output) attributes.push(s('langfuse.observation.output', redact(g.output)));
    if (g.failureReason) attributes.push(s('langfuse.observation.status_message', redact(g.failureReason)));

    const body = {
      resourceSpans: [{
        resource: { attributes: [s('service.name', 'glowleaf-copilot')] },
        scopeSpans: [{
          scope: { name: 'glowleaf.ai' },
          spans: [{
            traceId, spanId: randomBytes(8).toString('hex'), name: g.name, kind: 1,
            startTimeUnixNano: toNs(endMs - g.latencyMs), endTimeUnixNano: toNs(endMs), attributes,
            status: { code: g.status === 'ok' ? 1 : 2 },
          }],
        }],
      }],
    };
    const p = fetch(`${c.base}/api/public/otel/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`${c.pk}:${c.sk}`).toString('base64')}`, 'x-langfuse-ingestion-version': '4' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    }).then((r) => { if (!r.ok) console.warn('[langfuse] ingest HTTP', r.status); }).catch((e) => console.warn('[langfuse] ingest failed (ignored)', (e as Error).message))
      .finally(() => pending.delete(p));
    pending.add(p);
    return traceId;
  } catch (e) {
    console.warn('[langfuse] record failed (ignored)', (e as Error).message);
    return null;
  }
}

/** Await in-flight sends (scripts / serverless shutdown). Never throws. */
export async function flushLangfuse() {
  try { await Promise.allSettled([...pending]); } catch { /* ignore */ }
}

/** Basic-auth helper for the eval script's dataset/score REST calls. */
export function langfuseRest() {
  const c = cfg();
  if (!c) return null;
  const auth = `Basic ${Buffer.from(`${c.pk}:${c.sk}`).toString('base64')}`;
  return async (path: string, init: RequestInit = {}) => fetch(`${c.base}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: auth, ...(init.headers as object) }, signal: AbortSignal.timeout(15000) });
}
