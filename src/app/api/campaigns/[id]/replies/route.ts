import { handleHeavy, json, normReply, serviceForCampaign } from '../../../../../lib/api';
import { HttpError } from '../../../../../lib/services/campaign-service';
import { view } from '../../../../../lib/services/view';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Inject creator reply/replies. Simulated modes only (live replies come from Gmail polling). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleHeavy(req, async () => {
    const { id } = await params;
    const { svc, mode } = await serviceForCampaign(id, req);
    if (mode === 'live') throw new HttpError(400, 'Live campaigns receive replies via Gmail');
    const body = (await req.json()) as Record<string, unknown>;
    const list = Array.isArray(body.replies) ? body.replies : [body];
    const advance = Number(body.advance_ms ?? 0);
    const results = [];
    let at = Date.now() + (Number.isFinite(advance) ? advance : 0);
    for (const r of list) {
      const rep = normReply(r);
      if (!rep.body) throw new HttpError(400, 'Each reply needs a body');
      at += 1000;
      results.push((await svc.ingestInbound(id, rep, new Date(at))).result);
    }
    return json({ results, ...view(await svc.mustLoad(id)) });
  });
}
