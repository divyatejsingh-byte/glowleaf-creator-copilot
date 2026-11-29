import { handle, json, serviceForCampaign } from '../../../../../lib/api';
import { view } from '../../../../../lib/services/view';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(req, async () => {
    const { id } = await params;
    const { svc } = await serviceForCampaign(id, req);
    const body = (await req.json().catch(() => ({}))) as { confirm_live?: boolean };
    return json(view(await svc.launch(id, { confirmLive: body.confirm_live === true })));
  });
}
