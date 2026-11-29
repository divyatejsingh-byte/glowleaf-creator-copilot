// Entity fields are snake_case so they map 1:1 onto Supabase columns.
// All monetary values are INTEGER MINOR UNITS (e.g. paise). Never floats.

export const FINAL_STATUSES = ['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED', 'OPT_OUT'] as const;
export type FinalStatus = (typeof FINAL_STATUSES)[number];

export const ACTIVE_STATUSES = [
  'CREATED', 'VALIDATING', 'VALIDATION_FAILED', 'READY', 'INVITED', 'AWAITING_REPLY', 'NEGOTIATING',
  'AWAITING_FEE_CONFIRMATION', 'AWAITING_CLARIFICATION', 'REMINDER_SENT', 'PAUSED', 'ESCALATION_PENDING',
] as const;
export type ActiveStatus = (typeof ACTIVE_STATUSES)[number];
export type InvitationStatus = ActiveStatus | FinalStatus;

export type ExecutionMode = 'evaluation' | 'live' | 'demo';
export type CampaignStatus = 'CREATED' | 'VALIDATION_FAILED' | 'READY' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'STOPPED';

export type EscalationPolicy = 'report_as_escalated' | 'block_until_resolved';

export interface TimingConfig {
  reminder_after_ms: number;
  no_response_after_reminder_ms: number;
}

export interface Campaign {
  id: string;
  campaign_name: string;
  product: string;
  campaign_status: CampaignStatus;
  execution_mode: ExecutionMode;
  is_simulated: boolean;
  manager_email: string | null;
  total_invitations: number;
  confirmed_count: number;
  declined_count: number;
  no_response_count: number;
  escalated_count: number;
  total_confirmed_spend: number;
  timing: TimingConfig;
  currency: string;
  delivery_failures: number;
  escalation_policy: EscalationPolicy;
  summary_format: string | null;
  run_key: string | null;
  report_sent_at: string | null;
  stop_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface Creator {
  id: string;
  campaign_id: string;
  creator_external_id: string;
  name: string;
  email: string;
  niche: string | null;
  standard_fee: number;
  max_approved_fee: number;
  opt_out_status: boolean;
  created_at: string;
  updated_at: string;
}

export interface Invitation {
  id: string;
  invite_external_id: string;
  campaign_id: string;
  creator_id: string;
  deliverables: string;
  posting_deadline: string; // ISO date
  offered_fee: number;
  requested_fee: number | null;
  final_agreed_fee: number | null;
  current_status: InvitationStatus;
  max_counter_used: boolean;
  clarification_used: boolean;
  reminder_sent: boolean;
  manager_email: string;
  gmail_thread_id: string | null;
  position: number; // input order
  invited_at: string | null;
  last_outbound_at: string | null;
  reminder_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailMessage {
  id: string;
  campaign_id: string;
  invitation_id: string | null;
  gmail_message_id: string | null;
  gmail_thread_id: string | null;
  direction: 'OUTBOUND' | 'INBOUND';
  sender: string;
  recipient: string;
  subject: string;
  body: string;
  message_reference: string; // kind: INVITATION, REMINDER, CONFIRMATION, ...
  idempotency_key: string | null;
  received_at: string;
  processed_at: string | null;
  processing_status: 'SENT' | 'PROCESSED' | 'DEFERRED' | 'IGNORED' | 'FAILED' | 'UNCERTAIN';
}

export interface NegotiationEvent {
  id: string;
  campaign_id: string;
  invitation_id: string;
  event_type: string;
  previous_status: InvitationStatus | null;
  new_status: InvitationStatus | null;
  extracted_fee: number | null;
  decision: string;
  reason: string;
  created_at: string;
}

export interface Escalation {
  id: string;
  campaign_id: string;
  invitation_id: string;
  escalation_type: string;
  original_message_reference: string | null;
  reason: string;
  manager_decision: string | null;
  resolution_status: 'OPEN' | 'RESOLVED';
  created_at: string;
  resolved_at: string | null;
}

export interface AuditLog {
  id: string;
  campaign_id: string | null;
  invitation_id: string | null;
  action: string;
  actor_type: 'SYSTEM' | 'AI' | 'MANAGER' | 'CREATOR';
  reason: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface CampaignState {
  campaign: Campaign;
  creators: Creator[];
  invitations: Invitation[];
  messages: EmailMessage[];
  events: NegotiationEvent[];
  escalations: Escalation[];
  audit: AuditLog[];
}

export interface KillSwitch {
  paused: boolean;
  by: string | null;
  reason: string | null;
  at: string | null;
}
