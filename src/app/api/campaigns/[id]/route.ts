import { handle, json, serviceForCampaign } from '../../../../lib/api';
import { view } from '../../../../lib/services/view';

export const runtime = 'nodejs';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(req, async () => {
    const { id } = await params;
    const { svc } = await serviceForCampaign(id, req);
    return json(view(await svc.mustLoad(id)));
  });
}
