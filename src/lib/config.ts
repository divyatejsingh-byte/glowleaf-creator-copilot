import type { EscalationPolicy, TimingConfig } from './types';

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

export const defaultTiming = (): TimingConfig => ({
  reminder_after_ms: num(process.env.REMINDER_AFTER_MS, 24 * 3600_000),
  no_response_after_reminder_ms: num(process.env.NO_RESPONSE_AFTER_REMINDER_MS, 24 * 3600_000),
});

export const config = {
  currency: () => process.env.DEFAULT_CURRENCY || 'INR',
  brand: 'Glowleaf',
  // If true, an escalation still open when every other invitation is final is reported as ESCALATED.
  /** Policy A (default) 'report_as_escalated' | Policy B 'block_until_resolved'. ESCALATION_MARKS_FINAL=false is the legacy switch for B. */
  escalationPolicy: (): EscalationPolicy =>
    process.env.ESCALATION_POLICY === 'block_until_resolved' || (!process.env.ESCALATION_POLICY && process.env.ESCALATION_MARKS_FINAL === 'false')
      ? 'block_until_resolved' : 'report_as_escalated',
  summaryFormat: () => process.env.SUMMARY_FORMAT || 'legacy',
  maxDeliveryFailures: 3,
  maxAiRetries: 2,
  summarySubject: 'Creator outreach summary',
};

export const hasSupabase = () => !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
export const hasAnthropic = () => !!process.env.ANTHROPIC_API_KEY;
export const hasGmail = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
