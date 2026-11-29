import { handle, json } from '@/lib/api';
import { runCycle } from '@/lib/services/live';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Poll the Gmail inbox and run timers. */
export async function POST(req: Request) {
  return handle(req, async () => {
    return json(await runCycle());
  });
}
