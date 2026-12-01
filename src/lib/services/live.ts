/** Background cycle used by Vercel Cron, Inngest and the dashboard's Scan now button: timers + Gmail polling for RUNNING campaigns. */
import type { InboundEmail } from '../adapters/email';
import { hasGmail } from '../config';
import { getStore, type Store } from '../store';
import { CampaignService, depsFor } from './campaign-service';

export interface ScanStats {
  /** Emails seen in the inbox that did not belong to any live campaign (not on the roster). Counted once each. */
  ignored_unmatched: number;
  last_scan_at: string | null;
}

export const getScanStats = async (store: Store): Promise<ScanStats> =>
  (await store.getSetting<ScanStats>('scan_stats')) ?? { ignored_unmatched: 0, last_scan_at: null };

/**
 * Route polled emails to the campaign that owns the thread / [INV-XXX] subject. Anything that belongs to no campaign is
 * left untouched and counted once (claimKey dedupes across overlapping poll windows).
 */
export async function processPolledMessages(msgs: InboundEmail[], liveIds: string[], svc: CampaignService, store: Store) {
  let inbound = 0;
  let ignored = 0;
  for (const m of msgs) {
    let matched = false;
    for (const id of liveIds) {
      const state = await store.getCampaign(id);
      if (!state || !svc.canHandle(state, { thread_id: m.threadId, subject: m.subject, body: m.body })) continue;
      matched = true;
      await svc.ingestInbound(id, { thread_id: m.threadId, from: m.from, subject: m.subject, body: m.body, message_id: m.messageId, received_at: m.receivedAt });
      inbound++;
      break;
    }
    if (!matched && (await store.claimKey('ignored-inbound', m.messageId))) ignored++;
  }
  return { inbound, ignored };
}

export async function runCycle(now = new Date()) {
  const store = getStore();
  const campaigns = (await store.listCampaigns()).filter((c) => c.campaign_status === 'RUNNING');
  const out = { campaigns: campaigns.length, ticked: 0, inbound: 0, ignored: 0, errors: [] as string[] };
  const live = campaigns.filter((c) => c.execution_mode === 'live');

  // Gmail polling (live only). Dedupe is handled by claimKey on gmail message ids.
  if (live.length && hasGmail()) {
    try {
      const deps = depsFor('live');
      const svc = new CampaignService(deps);
      const since = (await store.getSetting<number>('gmail_last_poll')) ?? Date.now() - 24 * 3600_000;
      const started = Date.now();
      const msgs = (await deps.email.poll?.(since)) ?? [];
      const r = await processPolledMessages(msgs, live.map((c) => c.id), svc, store);
      out.inbound = r.inbound;
      out.ignored = r.ignored;
      await store.setSetting('gmail_last_poll', started - 60_000);
    } catch (e) {
      out.errors.push(`gmail: ${(e as Error).message}`);
    }
  }
  for (const c of campaigns) {
    try {
      await new CampaignService(depsFor(c.execution_mode)).tick(c.id, now);
      out.ticked++;
    } catch (e) {
      out.errors.push(`${c.id}: ${(e as Error).message}`);
    }
  }
  try {
    const prev = await getScanStats(store);
    await store.setSetting<ScanStats>('scan_stats', { ignored_unmatched: prev.ignored_unmatched + out.ignored, last_scan_at: new Date().toISOString() });
  } catch (e) {
    out.errors.push(`stats: ${(e as Error).message}`);
  }
  return out;
}
