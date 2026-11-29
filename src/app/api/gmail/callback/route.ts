import { handle, json } from '@/lib/api';
import { exchangeCode } from '@/lib/adapters/email/gmail';
import { HttpError } from '@/lib/services/campaign-service';
import { getStore } from '@/lib/store';

export const runtime = 'nodejs';

/** OAuth redirect target. Protected by the single-use `state` issued by the (manager-authenticated) connect route. */
export async function GET(req: Request) {
  return handle(req, async () => {
    const url = new URL(req.url);
    const store = getStore();
    const expected = await store.getSetting<string>('gmail_oauth_state');
    if (!expected || url.searchParams.get('state') !== expected) throw new HttpError(400, 'Invalid OAuth state');
    const code = url.searchParams.get('code');
    if (!code) throw new HttpError(400, url.searchParams.get('error') ?? 'Missing authorization code');
    await store.setSetting('gmail_oauth_state', '');
    await store.setSetting('gmail', { refresh_token: await exchangeCode(code), connected_at: new Date().toISOString() });
    return json({ connected: true });
  });
}
