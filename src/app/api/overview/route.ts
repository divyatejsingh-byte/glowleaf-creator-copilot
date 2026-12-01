import { handle, json } from '@/lib/api';
import { getScanStats } from '@/lib/services/live';
import { view } from '@/lib/services/view';
import { getSimStore, getStore } from '@/lib/store';

export const runtime = 'nodejs';

/** Read-only: the most recent campaigns (live and simulated) as full views in one call, for the "All campaigns" overview. */
export async function GET(req: Request) {
  return handle(req, async () => {
    const limit = Math.min(20, Math.max(1, Number(new URL(req.url).searchParams.get('limit') ?? 10) || 10));
    const live = getStore();
    const sim = getSimStore();
    const rows = [...(await live.listCampaigns()), ...(await sim.listCampaigns())].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
    const views = [];
    for (const r of rows) {
      const state = (await sim.getCampaign(r.id)) ?? (await live.getCampaign(r.id));
      if (state) views.push(view(state));
    }
    return json({ campaigns: views, stats: await getScanStats(live) });
  });
}
