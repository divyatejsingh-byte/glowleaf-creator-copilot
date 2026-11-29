import Anthropic from '@anthropic-ai/sdk';
import { config, hasAnthropic } from '../config';
import { recordGeneration } from '../observability/langfuse';
import { mockClassify } from './mock-classifier';
import { CLASSIFIER_PROMPT, CLASSIFIER_SYSTEM, DRAFTER_PROMPT, DRAFTER_SYSTEM, classifierUserPrompt } from './prompts';
import { ClassificationSchema, type Classification, type ClassifyInput } from './schema';

export interface TraceCtx { campaignId: string; invitationId?: string }

export interface Classifier {
  /** Returns null when no valid output could be produced (caller must escalate). */
  classify(input: ClassifyInput, ctx: TraceCtx): Promise<Classification | null>;
}

export interface Drafter {
  /** Returns null to fall back to the deterministic template. */
  draft(args: { intent: string; facts: string[]; mustContain: string[]; creatorName: string }, ctx: TraceCtx): Promise<string | null>;
}

const MODEL = () => process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';

function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object in model output');
  return JSON.parse(text.slice(start, end + 1));
}

interface LlmReply { text: string; inTok?: number; outTok?: number }

/** Shared loop: call the model, Zod-validate, retry, trace. Provider-specific code only supplies `call`. */
async function classifyWithRetries(call: (user: string) => Promise<LlmReply>, model: string, input: ClassifyInput, ctx: TraceCtx): Promise<Classification | null> {
  const user = classifierUserPrompt(input);
  const base = { name: 'classify-reply', ...ctx, model, promptName: CLASSIFIER_PROMPT.name, promptVersion: CLASSIFIER_PROMPT.version, input: user };
  let lastErr = '';
  for (let attempt = 0; attempt <= config.maxAiRetries; attempt++) {
    const t0 = Date.now();
    let reply: LlmReply | undefined;
    try {
      reply = await call(user);
      const parsed = ClassificationSchema.safeParse(extractJson(reply.text));
      const tel = { output: reply.text, inputTokens: reply.inTok, outputTokens: reply.outTok, latencyMs: Date.now() - t0, retryCount: attempt };
      if (parsed.success) {
        recordGeneration({ ...base, ...tel, status: 'ok', zodValid: true, classification: parsed.data.intent });
        return parsed.data;
      }
      lastErr = `Zod: ${parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; ')}`;
      recordGeneration({ ...base, ...tel, status: 'invalid', zodValid: false, failureReason: lastErr });
    } catch (e) {
      lastErr = (e as Error).message;
      recordGeneration({ ...base, output: reply?.text, inputTokens: reply?.inTok, outputTokens: reply?.outTok, latencyMs: Date.now() - t0, retryCount: attempt, status: 'error', zodValid: false, failureReason: lastErr });
    }
  }
  console.warn('[classifier] giving up after retries:', lastErr);
  return null;
}

export class ClaudeClassifier implements Classifier {
  private client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  classify(input: ClassifyInput, ctx: TraceCtx): Promise<Classification | null> {
    return classifyWithRetries(async (user) => {
      const res = await this.client.messages.create({ model: MODEL(), max_tokens: 700, system: CLASSIFIER_SYSTEM, messages: [{ role: 'user', content: user }] });
      return { text: res.content.map((b) => (b.type === 'text' ? b.text : '')).join(''), inTok: res.usage?.input_tokens, outTok: res.usage?.output_tokens };
    }, MODEL(), input, ctx);
  }
}

const GEMINI_MODEL = () => process.env.GEMINI_MODEL || 'gemini-3.8-flash';

/** Google Gemini via the documented generateContent REST endpoint (JSON-mode). Key is sent in a header, never in the URL. */
export class GeminiClassifier implements Classifier {
  classify(input: ClassifyInput, ctx: TraceCtx): Promise<Classification | null> {
    const model = GEMINI_MODEL();
    return classifyWithRetries(async (user) => {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY ?? '' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: CLASSIFIER_SYSTEM }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }; error?: { message?: string } };
      if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${j.error?.message?.slice(0, 200) ?? 'error'}`);
      const text = (j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
      return { text, inTok: j.usageMetadata?.promptTokenCount, outTok: j.usageMetadata?.candidatesTokenCount };
    }, model, input, ctx);
  }
}

export class MockClassifier implements Classifier {
  async classify(input: ClassifyInput): Promise<Classification | null> {
    return mockClassify(input);
  }
}

export class ClaudeDrafter implements Drafter {
  private client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  async draft(args: { intent: string; facts: string[]; mustContain: string[]; creatorName: string }, ctx: TraceCtx) {
    const t0 = Date.now();
    const user = `Intent: ${args.intent}\nCreator first name: ${args.creatorName.split(' ')[0]}\nFacts (use only these):\n${args.facts.map((f) => `- ${f}`).join('\n')}`;
    try {
      const res = await this.client.messages.create({ model: MODEL(), max_tokens: 400, system: DRAFTER_SYSTEM, messages: [{ role: 'user', content: user }] });
      const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
      const ok = args.mustContain.every((m) => text.includes(m));
      // Guard: any number-like amount in the draft that isn't one of the allowed facts voids the draft.
      const allowed = new Set(args.mustContain.map((m) => m.replace(/\D/g, '')));
      const amounts = (text.match(/\d[\d,]{3,}/g) ?? []).map((a) => a.replace(/\D/g, ''));
      const clean = ok && amounts.every((a) => allowed.has(a)) && text.length > 20;
      recordGeneration({ name: 'draft-reply', ...ctx, model: MODEL(), promptName: DRAFTER_PROMPT.name, promptVersion: DRAFTER_PROMPT.version, input: user, output: text, inputTokens: res.usage?.input_tokens, outputTokens: res.usage?.output_tokens, latencyMs: Date.now() - t0, status: clean ? 'ok' : 'invalid', zodValid: clean, retryCount: 0, failureReason: clean ? undefined : 'draft failed fee guard' });
      return clean ? text : null;
    } catch (e) {
      recordGeneration({ name: 'draft-reply', ...ctx, model: MODEL(), promptName: DRAFTER_PROMPT.name, promptVersion: DRAFTER_PROMPT.version, input: user, latencyMs: Date.now() - t0, status: 'error', retryCount: 0, failureReason: (e as Error).message });
      return null;
    }
  }
}

/** Gemini is the default provider; Claude is only used if explicitly selected (LLM_PROVIDER=claude) or it is the only key present. */
export function llmProvider(): 'claude' | 'gemini' | null {
  const want = process.env.LLM_PROVIDER;
  if (want === 'gemini') return process.env.GEMINI_API_KEY ? 'gemini' : null;
  if (want === 'claude') return hasAnthropic() ? 'claude' : null;
  return process.env.GEMINI_API_KEY ? 'gemini' : hasAnthropic() ? 'claude' : null;
}

export const makeLlmClassifier = (): Classifier | null => {
  const p = llmProvider();
  return p === 'claude' ? new ClaudeClassifier() : p === 'gemini' ? new GeminiClassifier() : null;
};

/** Simulated modes ALWAYS use the heuristic classifier (no external calls); live mode uses the configured LLM. */
export const makeClassifier = (mode: 'evaluation' | 'live' | 'demo'): Classifier =>
  (mode === 'live' ? makeLlmClassifier() : null) ?? new MockClassifier();

export const makeDrafter = (mode: 'evaluation' | 'live' | 'demo'): Drafter | null =>
  mode === 'live' && hasAnthropic() && process.env.AI_DRAFTING === 'true' ? new ClaudeDrafter() : null;
