import { z } from 'zod';

export const INTENTS = [
  'ACCEPTANCE', 'COUNTEROFFER', 'DECLINE', 'UNCLEAR', 'EXCLUSIVITY_REQUEST', 'AD_USAGE_REQUEST', 'OTHER_SPECIAL_REQUEST', 'OPT_OUT',
] as const;

export const ClassificationSchema = z.object({
  intent: z.enum(INTENTS),
  requested_fee: z.number().nonnegative().nullable(),
  accepted_fee: z.number().nonnegative().nullable(),
  currency: z.string().min(1),
  explicit_acceptance: z.boolean(),
  special_requests: z.array(z.string()),
  opt_out_detected: z.boolean(),
  clarification_required: z.boolean(),
  confidence: z.number().min(0).max(100),
  explanation: z.string(),
  evidence_spans: z.array(z.string()),
});
export type Classification = z.infer<typeof ClassificationSchema>;

export interface ClassifyInput {
  subject: string;
  body: string;
  /** Only the fee currently on the table is shared with the model; max_fee is NEVER sent. */
  offered_fee_major: number;
  currency: string;
  clarification_used: boolean;
}
