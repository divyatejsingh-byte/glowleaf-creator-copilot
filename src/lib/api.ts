import { NextResponse } from 'next/server';
import { AuthError, requireManager } from './auth';
import { fromJson, parseWorkbook, type RawInput } from './engine/parse-input';
import { guard, limits, noteAuthFailure } from './security';
import { CampaignService, depsFor, HttpError } from './services/campaign-service';
import type { ScriptedReply } from './services/scenario';
import { getSimStore, getStore } from './store';
import type { EscalationPolicy, ExecutionMode, TimingConfig } from './types';

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status });

/** Wraps every route: rate limit + body-size guard first, uniform error mapping after. */
export async function handle(req: Request, fn: () => Promise<Response>, opts: { heavy?: boolean } = {}): Promise<Response> {
  try {
    guard(req, opts);
    return await fn();
  } catch (e) {
    if (e instanceof AuthError) { noteAuthFailure(req); return json({ error: e.message }, 401); }
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('[api]', e);
    return json({ error: 'Internal error' }, 500); // never leak internals / secrets to the public
  }
}

/**
 * Locate a campaign. Simulated campaigns live ONLY in the dedicated sim store and are public.
 * Live campaigns live ONLY in the live store and require manager auth (always strict).
 */
export async function serviceForCampaign(id: string, req: Request) {
  if (await getSimStore().getCampaign(id)) {
    const c = (await getSimStore().getCampaign(id))!.campaign;
    return { svc: new CampaignService(depsFor(c.execution_mode)), mode: c.execution_mode, actor: 'public' };
  }
  const actor = await requireManager(req, true);
  const c = (await getStore().getCampaign(id))?.campaign;
  if (!c) throw new HttpError(404, `Campaign ${id} not found`);
  return { svc: new CampaignService(depsFor(c.execution_mode)), mode: c.execution_mode, actor };
}

export interface CreateRequest {
  raw: RawInput;
  mode: ExecutionMode;
  timing: Partial<TimingConfig>;
  runKey: string | null;
  replies: ScriptedReply[];
  simulateTime: boolean;
  launch: boolean;
  confirmLive: boolean;
  escalationPolicy?: EscalationPolicy;
  summaryFormat: string | null;
}

/** Accepts JSON ({creators, invitations, ...}) or multipart/form-data with an .xlsx `file`. */
export async function parseCreateRequest(req: Request, defaultMode: ExecutionMode): Promise<CreateRequest> {
  const lim = limits();
  const ct = req.headers.get('content-type') ?? '';
  let raw: RawInput;
  let opts: Record<string, unknown> = {};
  if (ct.includes('multipart/form-data')) {
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) throw new HttpError(400, 'Missing .xlsx upload in form field "file"');
    if (file.size > lim.maxBodyBytes) throw new HttpError(413, 'Upload too large');
    const j = (k: string) => { const v = form.get(k); if (typeof v !== 'string' || !v) return undefined; try { return JSON.parse(v); } catch { return v; } };
    opts = { mode: j('mode'), run_key: j('run_key'), launch: j('launch'), confirm_live: j('confirm_live'), replies: j('replies'), simulate_time: j('simulate_time'), timing: j('timing'), reminder_after_ms: j('reminder_after_ms'), no_response_after_reminder_ms: j('no_response_after_reminder_ms'), escalation_policy: j('escalation_policy'), summary_format: j('summary_format') };
    try {
      raw = await parseWorkbook(await file.arrayBuffer(), j('column_map') as Record<string, string> | undefined);
    } catch {
      throw new HttpError(400, 'Could not read the upload as an .xlsx workbook');
    }
  } else {
    const text = await req.text();
    if (text.length > lim.maxBodyBytes) throw new HttpError(413, 'Request body too large');
    let body: Record<string, unknown>;
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { throw new HttpError(400, 'Body must be valid JSON or multipart form-data'); }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Body must be a JSON object');
    raw = fromJson(body);
    opts = body;
  }
  if ((raw.sheets.creators?.length ?? 0) > lim.maxRows || (raw.sheets.invitations?.length ?? 0) > lim.maxRows) throw new HttpError(413, `Too many rows (max ${lim.maxRows} per sheet)`);
  if (Array.isArray(opts.replies) && opts.replies.length > lim.maxReplies) throw new HttpError(413, `Too many replies (max ${lim.maxReplies})`);
  const mode = (['evaluation', 'live', 'demo'].includes(String(opts.mode)) ? opts.mode : defaultMode) as ExecutionMode;
  const t = (opts.timing ?? {}) as Partial<TimingConfig>;
  const timing: Partial<TimingConfig> = {
    reminder_after_ms: numOr(opts.reminder_after_ms, t.reminder_after_ms),
    no_response_after_reminder_ms: numOr(opts.no_response_after_reminder_ms, t.no_response_after_reminder_ms),
  };
  const pol = opts.escalation_policy;
  return {
    raw, mode, timing, runKey: typeof opts.run_key === 'string' && opts.run_key ? opts.run_key.slice(0, 200) : null,
    replies: Array.isArray(opts.replies) ? (opts.replies as ScriptedReply[]).map(normReply) : [],
    simulateTime: opts.simulate_time !== false && opts.simulate_time !== 'false',
    launch: opts.launch === true || opts.launch === 'true', confirmLive: opts.confirm_live === true || opts.confirm_live === 'true',
    escalationPolicy: pol === 'block_until_resolved' || pol === 'report_as_escalated' ? pol : undefined,
    summaryFormat: typeof opts.summary_format === 'string' ? opts.summary_format : null,
  };
}

const numOr = (...vals: unknown[]) => { for (const v of vals) if (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) return Number(v); return undefined; };

/** Accept the friendlier fixture shape (reply/message/text/classification) as well as the canonical one. */
export function normReply(r: unknown): ScriptedReply {
  const o = (r ?? {}) as Record<string, unknown>;
  return {
    invite_id: (o.invite_id ?? o.inviteId ?? o.invitation_id) as string | undefined,
    thread_id: o.thread_id as string | undefined, from: o.from as string | undefined, subject: o.subject as string | undefined,
    body: String(o.body ?? o.reply ?? o.message ?? o.text ?? '').slice(0, 20_000), message_id: o.message_id as string | undefined,
    classification: o.classification, phase: o.phase === 'after_reminder' ? 'after_reminder' : 'initial',
  };
}

/** Expensive (scenario-running) public endpoints get the stricter rate limit. */
export const handleHeavy = (req: Request, fn: () => Promise<Response>) => handle(req, fn, { heavy: true });
