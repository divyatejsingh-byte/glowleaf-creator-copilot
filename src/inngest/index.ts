import { Inngest } from 'inngest';
import { runCycle } from '@/lib/services/live';

export const inngest = new Inngest({ id: 'glowleaf-copilot' });

/** Durable scheduled job: reminders, no-response closure, Gmail polling. Retries are handled by Inngest. */
export const cycle = inngest.createFunction(
  { id: 'campaign-cycle', retries: 3, triggers: [{ cron: '*/5 * * * *' }] },
  async ({ step }) => step.run('run-cycle', () => runCycle()),
);

export const functions = [cycle];
