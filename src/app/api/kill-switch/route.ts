import { z } from 'zod';
import { handle, json } from '@/lib/api';
import { CampaignService, depsFor, HttpError } from '@/lib/services/campaign-service';
import { storeFor } from '@/lib/store';

// The switch never sends mail, so it must not require (or construct) a live mail adapter.
const switchSvc = (scope: string) => new CampaignService({ ...depsFor('evaluation'), store: storeFor(scope === 'simulated' ? 'evaluation' : 'live') });

export const runtime = 'nodejs';

/** Two independent switches: scope "live" (default) and scope "simulated" (evaluation/demo sandbox). */
const scopeOf = (req: Request) => (new URL(req.url).searchParams.get('scope') === 'simulated' ? 'simulated' : 'live');

export async function GET(req: Request) {
  return handle(req, async () => {
    const scope = scopeOf(req);
    const svc = switchSvc(scope);
    const state = await svc.killSwitch();
    return json({ scope, state, log: (await storeFor(scope === 'simulated' ? 'evaluation' : 'live').getSetting('kill_switch_log')) ?? [] });
  });
}

const Body = z.object({ paused: z.boolean(), reason: z.string().min(1, 'reason is required').max(500) });

/** PAUSE ALL AUTOMATION / RESUME. Halts every outbound email, negotiation, reminder and queued job; DB state is preserved. */
export async function POST(req: Request) {
  return handle(req, async () => {
    const scope = scopeOf(req);
    const actor = scope === 'live' ? 'live-operator' : 'sandbox-operator';
    const p = Body.safeParse(await req.json().catch(() => null));
    if (!p.success) throw new HttpError(400, p.error.issues.map((i) => i.message).join('; '));
    return json({ scope, state: await switchSvc(scope).setKillSwitch(p.data.paused, actor, p.data.reason) });
  });
}
