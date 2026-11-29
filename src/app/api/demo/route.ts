import { handleHeavy, json } from '@/lib/api';
import { DEMO_INPUT, DEMO_REPLIES } from '@/lib/demo';
import { fromJson } from '@/lib/engine/parse-input';
import { CampaignService, depsFor } from '@/lib/services/campaign-service';
import { runScenario } from '@/lib/services/scenario';
import { view } from '@/lib/services/view';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Pre-seeded, fully simulated campaign (fictional creators, no external email). */
export async function POST(req: Request) {
  return handleHeavy(req, async () => {
    const svc = new CampaignService(depsFor('demo'));
    const res = await runScenario(svc, fromJson(DEMO_INPUT), DEMO_REPLIES, { mode: 'demo', timing: { reminder_after_ms: 1000, no_response_after_reminder_ms: 1000 } });
    return json({ ...view(res.campaign), simulated: true, notice: 'SIMULATED DEMO DATA - no real emails were sent' });
  });
}
