/**
 * Gmail adapter using the documented Gmail REST API (users.messages.send / list / get) over fetch.
 * Refresh token comes from env or from the settings store after the OAuth callback.
 */
import type { EmailAdapter, InboundEmail, OutboundEmail, SendResult } from './index';
import { getStore } from '../../store';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.readonly'];

export function oauthUrl(state: string) {
  const p = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? '', redirect_uri: process.env.GOOGLE_REDIRECT_URI ?? '', response_type: 'code',
    scope: GMAIL_SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

export async function exchangeCode(code: string): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID ?? '', client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '', redirect_uri: process.env.GOOGLE_REDIRECT_URI ?? '', grant_type: 'authorization_code' }),
  });
  const j = (await res.json()) as { refresh_token?: string; error?: string };
  if (!res.ok || !j.refresh_token) throw new Error(`OAuth exchange failed: ${j.error ?? res.status}`);
  return j.refresh_token;
}

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const strip = (s: string) => s.replace(/[\r\n]+/g, ' '); // header-injection guard

export class GmailAdapter implements EmailAdapter {
  readonly name = 'gmail';
  private token: { value: string; exp: number } | null = null;

  private async accessToken(): Promise<string> {
    if (this.token && this.token.exp > Date.now() + 30_000) return this.token.value;
    const refresh = process.env.GMAIL_REFRESH_TOKEN || ((await getStore().getSetting<{ refresh_token: string }>('gmail'))?.refresh_token ?? '');
    if (!refresh) throw new Error('Gmail is not connected (no refresh token). Connect Gmail first.');
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID ?? '', client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '', refresh_token: refresh, grant_type: 'refresh_token' }),
    });
    const j = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !j.access_token) throw new Error(`Gmail auth failure: ${j.error ?? res.status}`);
    this.token = { value: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  async send(e: OutboundEmail): Promise<SendResult> {
    const raw = [`To: ${strip(e.to)}`, `Subject: ${encodeHeader(strip(e.subject))}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', '', e.body].join('\r\n');
    const res = await fetch(`${GMAIL}/messages/send`, {
      method: 'POST', headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ raw: b64url(raw), ...(e.threadId ? { threadId: e.threadId } : {}) }),
    });
    const j = (await res.json()) as { id?: string; threadId?: string; error?: { message?: string } };
    if (!res.ok || !j.id) throw new Error(`Gmail send failed: ${j.error?.message ?? res.status}`);
    return { messageId: j.id, threadId: j.threadId ?? j.id }; // only "sent" once Gmail returns an id
  }

  async poll(sinceMs: number): Promise<InboundEmail[]> {
    const auth = { authorization: `Bearer ${await this.accessToken()}` };
    const after = Math.floor(sinceMs / 1000);
    const q = encodeURIComponent(`in:inbox after:${after}`);
    const list = (await (await fetch(`${GMAIL}/messages?q=${q}&maxResults=50`, { headers: auth })).json()) as { messages?: { id: string }[] };
    const out: InboundEmail[] = [];
    for (const m of list.messages ?? []) {
      const msg = (await (await fetch(`${GMAIL}/messages/${m.id}?format=full`, { headers: auth })).json()) as GmailMessage;
      const h = (n: string) => msg.payload?.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? '';
      out.push({ messageId: msg.id, threadId: msg.threadId, from: (/<([^>]+)>/.exec(h('from'))?.[1] ?? h('from')).trim(), to: h('to'), subject: h('subject'), body: plainText(msg.payload), receivedAt: new Date(Number(msg.internalDate)).toISOString() });
    }
    return out;
  }
}

interface GmailPart { mimeType?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] }
interface GmailMessage { id: string; threadId: string; internalDate: string; payload?: GmailPart }

function plainText(p?: GmailPart): string {
  if (!p) return '';
  if (p.mimeType === 'text/plain' && p.body?.data) return Buffer.from(p.body.data, 'base64url').toString('utf8');
  for (const c of p.parts ?? []) { const t = plainText(c); if (t) return t; }
  if (p.body?.data) return Buffer.from(p.body.data, 'base64url').toString('utf8');
  return '';
}

/** Strip quoted history so the classifier only sees the creator's new text. */
export function stripQuoted(body: string): string {
  const lines = body.split(/\r?\n/);
  const cut = lines.findIndex((l) => /^On .+wrote:\s*$/i.test(l.trim()) || /^>/.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l.trim()));
  return (cut >= 0 ? lines.slice(0, cut) : lines).join('\n').trim();
}
