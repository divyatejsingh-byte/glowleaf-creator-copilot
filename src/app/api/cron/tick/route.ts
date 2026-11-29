import { handleHeavy, json } from '@/lib/api';
import { runCycle } from '@/lib/services/live';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Vercel Cron fallback (Inngest is primary). Requires `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  return handleHeavy(req, async () => {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return json({ error: 'Unauthorized' }, 401);
    return json(await runCycle());
  });
}
