import { handleHeavy, json, serviceForCampaign } from '../../../../../lib/api';
import { view } from '../../../../../lib/services/view';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Run reminder / no-response timers. `advance_ms` fast-forwards a virtual clock (simulated modes only). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleHeavy(req, async () => {
    const { id } = await params;
    const { svc, mode } = await serviceForCampaign(id, req);
    const body = (await req.json().catch(() => ({}))) as { advance_ms?: number };
    const adv = mode === 'live' ? 0 : Number(body.advance_ms ?? 0) || 0;
    return json(view(await svc.tick(id, new Date(Date.now() + adv))));
  });
}
