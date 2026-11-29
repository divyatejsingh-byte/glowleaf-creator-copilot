import { createClient } from '@supabase/supabase-js';
import { hasSupabase } from './config';

export class AuthError extends Error { status = 401; }

/**
 * Manager-only guard for live functionality. Accepts either a Supabase access token
 * (Authorization: Bearer <jwt>, optionally restricted by MANAGER_EMAILS) or the shared MANAGER_API_KEY (x-api-key).
 * When `strict` is false and no auth is configured at all (local dev, simulated modes), the request is allowed.
 */
export async function requireManager(req: Request, strict: boolean): Promise<string> {
  const key = process.env.MANAGER_API_KEY;
  const supa = hasSupabase();
  if (!key && !supa) {
    if (strict) throw new AuthError('Manager auth is not configured (set MANAGER_API_KEY or Supabase); live mode is disabled');
    return 'anonymous';
  }
  const apiKey = req.headers.get('x-api-key');
  if (key && apiKey && timingSafeEq(apiKey, key)) return 'manager-api-key';
  const bearer = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
  if (supa && bearer) {
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
    const { data, error } = await db.auth.getUser(bearer);
    const email = data.user?.email?.toLowerCase();
    const allow = (process.env.MANAGER_EMAILS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!error && email && (allow.length === 0 || allow.includes(email))) return email;
  }
  if (!strict) {
    // Non-strict + auth configured: still require credentials for state-changing global controls.
    throw new AuthError('Unauthorized');
  }
  throw new AuthError('Unauthorized');
}

function timingSafeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
