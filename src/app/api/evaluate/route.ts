import { handleHeavy, json, parseCreateRequest } from '@/lib/api';
import { CampaignService, depsFor } from '@/lib/services/campaign-service';
import { runScenario } from '@/lib/services/scenario';
import { view } from '@/lib/services/view';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * One-shot evaluation endpoint. PUBLIC and strictly simulated:
 *  - always uses the mock email adapter and the dedicated in-memory sim store (never Gmail, never Supabase/live records)
 *  - a request asking for mode "live" is refused outright.
 * Body: { creators, invitations, replies?: [{invite_id, body, classification?, phase?}], run_key?, timing?, simulate_time?,
 *         escalation_policy?, summary_format? } or multipart: file=<.xlsx> + optional replies (JSON string).
 * Same `run_key` => same stored result (idempotent, no duplicate side effects).
 */
export async function POST(req: Request) {
  return handleHeavy(req, async () => {
    const r = await parseCreateRequest(req, 'evaluation');
    if (r.mode === 'live') return json({ error: 'Live mode is not available on the evaluation endpoint' }, 400);
    const svc = new CampaignService(depsFor(r.mode));
    const result = await runScenario(svc, r.raw, r.replies, {
      mode: r.mode, timing: r.timing, runKey: r.runKey, simulateTime: r.simulateTime, escalationPolicy: r.escalationPolicy, summaryFormat: r.summaryFormat,
    });
    if (result.validation && !result.validation.ok) {
      return json({
        status: 'VALIDATION_FAILED', campaign_id: result.campaign.campaign.id, emails_sent_to_creators: 0,
        errors: result.validation.errors, warnings: result.validation.warnings,
        outbox: view(result.campaign).outbox,
      }, 422);
    }
    return json({ ...view(result.campaign), warnings: result.validation?.warnings ?? [], reused: result.reused });
  });
}
