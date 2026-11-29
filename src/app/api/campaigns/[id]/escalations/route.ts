import { z } from 'zod';
import { handle, json, serviceForCampaign } from '../../../../../lib/api';
import { HttpError } from '../../../../../lib/services/campaign-service';
import { view } from '../../../../../lib/services/view';

export const runtime = 'nodejs';

const Body = z.object({
  escalation_id: z.string().optional(), invite_id: z.string().optional(),
  decision: z.enum(['APPROVE', 'REJECT', 'HANDLE_MANUALLY', 'RESUME']), note: z.string().max(1000).optional(),
}).refine((b) => b.escalation_id || b.invite_id, 'escalation_id or invite_id required');

/** Explicit manager resolution of a paused invitation. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(req, async () => {
    const { id } = await params;
    const { svc, actor } = await serviceForCampaign(id, req);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => i.message).join('; '));
    const b = parsed.data;
    return json(view(await svc.resolveEscalation(id, { escalation_id: b.escalation_id, invite_id: b.invite_id }, b.decision, b.note, actor)));
  });
}
