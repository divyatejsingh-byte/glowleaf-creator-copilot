import { randomUUID } from 'node:crypto';
import { handle, json } from '@/lib/api';
import { requireManager } from '@/lib/auth';
import { oauthUrl } from '@/lib/adapters/email/gmail';
import { hasGmail } from '@/lib/config';
import { getStore } from '@/lib/store';
import { HttpError } from '@/lib/services/campaign-service';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  return handle(req, async () => {
    await requireManager(req, true);
    if (!hasGmail()) throw new HttpError(400, 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not configured');
    const state = randomUUID();
    await getStore().setSetting('gmail_oauth_state', state);
    return json({ url: oauthUrl(state) }); // header-auth cannot ride a browser redirect; client navigates
  });
}
