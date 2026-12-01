import { handle, json } from '@/lib/api';
import { getScanStats } from '@/lib/services/live';
import { getStore } from '@/lib/store';

export const runtime = 'nodejs';

/** Read-only scan counters: emails ignored because they were not on the roster, and when the inbox was last scanned. */
export async function GET(req: Request) {
  return handle(req, async () => json({ ...(await getScanStats(getStore())), server_time: new Date().toISOString() }));
}
