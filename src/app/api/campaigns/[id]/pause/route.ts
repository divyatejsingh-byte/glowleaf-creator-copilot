import { handle, json, serviceForCampaign } from '../../../../../lib/api';
import { view } from '../../../../../lib/services/view';

export const runtime = 'nodejs';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(req, async () => {
    const { id } = await params;
    const { svc, actor } = await serviceForCampaign(id, req);
    const b = (await req.json().catch(() => ({}))) as { paused?: boolean; reason?: string };
    return json(view(await svc.setCampaignPaused(id, b.paused !== false, actor, b.reason ?? 'manual')));
  });
}
