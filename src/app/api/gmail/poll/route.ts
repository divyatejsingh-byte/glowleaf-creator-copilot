import { handle, json } from '@/lib/api';
import { requireManager } from '@/lib/auth';
import { runCycle } from '@/lib/services/live';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Manager-triggered poll (Gmail inbox + timers). */
export async function POST(req: Request) {
  return handle(req, async () => {
    await requireManager(req, true);
    return json(await runCycle());
  });
}
