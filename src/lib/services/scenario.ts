/** Runs a full scripted campaign (evaluation / demo) through the SAME service used in live mode. */
import type { RawInput } from '../engine/parse-input';
import type { EscalationPolicy, ExecutionMode, TimingConfig } from '../types';
import { CampaignService, type InboundInput } from './campaign-service';

export interface ScriptedReply extends InboundInput {
  /** 'initial' replies arrive before the reminder; 'after_reminder' ones after it. */
  phase?: 'initial' | 'after_reminder';
}

export async function runScenario(
  svc: CampaignService, raw: RawInput, replies: ScriptedReply[],
  opts: { mode: ExecutionMode; timing?: Partial<TimingConfig>; runKey?: string | null; simulateTime?: boolean; escalationPolicy?: EscalationPolicy; summaryFormat?: string | null },
) {
  const t0 = Date.now();
  const created = await svc.createCampaign(raw, { mode: opts.mode, timing: opts.timing, runKey: opts.runKey, escalationPolicy: opts.escalationPolicy, summaryFormat: opts.summaryFormat });
  if (created.reused || !created.validation?.ok) return created;
  const id = created.campaign.campaign.id;
  let state = await svc.launch(id, { confirmLive: false, now: new Date(t0) });
  let clock = t0;
  const play = async (phase: 'initial' | 'after_reminder') => {
    for (const r of replies.filter((x) => (x.phase ?? 'initial') === phase)) {
      clock += 1000;
      ({ state } = await svc.ingestInbound(id, r, new Date(clock)));
    }
  };
  await play('initial');
  if (opts.simulateTime !== false) {
    const t = state.campaign.timing;
    clock += t.reminder_after_ms + 1;
    state = await svc.tick(id, new Date(clock));
    await play('after_reminder');
    clock += t.no_response_after_reminder_ms + 1;
    state = await svc.tick(id, new Date(clock));
  }
  return { ...created, campaign: state };
}
