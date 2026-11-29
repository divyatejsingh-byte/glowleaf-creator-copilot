/** Background cycle used by Vercel Cron and Inngest: timers + Gmail polling for RUNNING campaigns. */
import { CampaignService, depsFor } from './campaign-service';
import { getStore } from '../store';
import { hasGmail } from '../config';

export async function runCycle(now = new Date()) {
  const store = getStore();
  const campaigns = (await store.listCampaigns()).filter((c) => c.campaign_status === 'RUNNING');
  const out = { campaigns: campaigns.length, ticked: 0, inbound: 0, errors: [] as string[] };
  const live = campaigns.filter((c) => c.execution_mode === 'live');

  // Gmail polling (live only). Dedupe is handled by claimKey on gmail message ids.
  if (live.length && hasGmail()) {
    try {
      const svc = new CampaignService(depsFor('live'));
      const since = (await store.getSetting<number>('gmail_last_poll')) ?? Date.now() - 24 * 3600_000;
      const started = Date.now();
      const msgs = (await depsFor('live').email.poll?.(since)) ?? [];
      for (const m of msgs) {
        for (const c of live) {
          const state = await store.getCampaign(c.id);
          if (!state || !svc.canHandle(state, { thread_id: m.threadId, subject: m.subject, body: m.body })) continue;
          await svc.ingestInbound(c.id, { thread_id: m.threadId, from: m.from, subject: m.subject, body: m.body, message_id: m.messageId, received_at: m.receivedAt });
          out.inbound++;
          break;
        }
      }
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
  return out;
}
