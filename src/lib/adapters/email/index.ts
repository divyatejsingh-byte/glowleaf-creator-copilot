import { hasGmail } from '../../config';
import type { ExecutionMode } from '../../types';
import { ConfigError } from './errors';
import { GmailAdapter } from './gmail';

export interface OutboundEmail { to: string; subject: string; body: string; threadId?: string | null }
export interface SendResult { messageId: string; threadId: string }
export interface InboundEmail { messageId: string; threadId: string; from: string; to: string; subject: string; body: string; receivedAt: string }

export interface EmailAdapter {
  readonly name: string;
  send(email: OutboundEmail): Promise<SendResult>;
  /** Live adapters poll Gmail; the mock adapter has nothing to poll (inbound arrives via the API). */
  poll?(sinceMs: number): Promise<InboundEmail[]>;
  /** Look in the provider's Sent folder; used to reconcile sends whose outcome is unknown. */
  findSent?(to: string, subject: string, sinceMs: number): Promise<{ messageId: string; threadId: string } | null>;
}

let seq = 0;
/** Simulated delivery: never touches the network. */
export class MockEmailAdapter implements EmailAdapter {
  readonly name = 'mock';
  async send(e: OutboundEmail): Promise<SendResult> {
    seq++;
    return { messageId: `mock-msg-${Date.now().toString(36)}-${seq}`, threadId: e.threadId ?? `mock-thread-${Date.now().toString(36)}-${seq}` };
  }
}

export function makeEmailAdapter(mode: ExecutionMode): EmailAdapter {
  if (mode === 'live') {
    if (!hasGmail()) throw new ConfigError('Live mode requires Gmail OAuth credentials (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)');
    return new GmailAdapter();
  }
  return new MockEmailAdapter();
}
