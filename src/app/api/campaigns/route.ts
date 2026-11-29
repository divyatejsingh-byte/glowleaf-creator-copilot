import { handle, handleHeavy, json, parseCreateRequest } from '@/lib/api';
import { requireManager } from '@/lib/auth';
import { CampaignService, depsFor } from '@/lib/services/campaign-service';
import { runScenario } from '@/lib/services/scenario';
import { view } from '@/lib/services/view';
import { getSimStore, getStore } from '@/lib/store';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Manager-only listing (live and simulated). The public has no way to enumerate campaigns. */
export async function GET(req: Request) {
  return handle(req, async () => {
    await requireManager(req, true);
    return json({ campaigns: [...(await getStore().listCampaigns()), ...(await getSimStore().listCampaigns())] });
  });
}

/** Create a campaign (validates the whole file first). Live mode: manager-only; nothing is sent until /launch with confirm_live. */
export async function POST(req: Request) {
  return handleHeavy(req, async () => {
    const r = await parseCreateRequest(req, 'evaluation');
    if (r.mode === 'live') await requireManager(req, true);
    const svc = new CampaignService(depsFor(r.mode));
    // Scripted replies only make sense for simulated modes; live replies arrive via Gmail.
    if (r.mode !== 'live' && (r.replies.length > 0 || r.launch)) {
      const res = await runScenario(svc, r.raw, r.replies, { mode: r.mode, timing: r.timing, runKey: r.runKey, simulateTime: r.simulateTime, escalationPolicy: r.escalationPolicy, summaryFormat: r.summaryFormat });
      return resp(res);
    }
    const res = await svc.createCampaign(r.raw, { mode: r.mode, timing: r.timing, runKey: r.runKey, escalationPolicy: r.escalationPolicy, summaryFormat: r.summaryFormat });
    if (res.validation?.ok && r.mode === 'live' && r.launch) await svc.launch(res.campaign.campaign.id, { confirmLive: r.confirmLive });
    const fresh = await svc.mustLoad(res.campaign.campaign.id);
    return resp({ ...res, campaign: fresh });
  });
}

function resp(res: Awaited<ReturnType<typeof runScenario>>) {
  if (res.validation && !res.validation.ok) {
    return json({ status: 'VALIDATION_FAILED', campaign_id: res.campaign.campaign.id, emails_sent_to_creators: 0, errors: res.validation.errors, warnings: res.validation.warnings }, 422);
  }
  return json({ ...view(res.campaign), warnings: res.validation?.warnings ?? [] }, 201);
}
