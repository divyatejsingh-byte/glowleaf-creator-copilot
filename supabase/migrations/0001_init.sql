-- Glowleaf Creator Copilot: initial schema.
-- Money = bigint MINOR units (paise). External ids (C001, INV-001) are kept separate from internal UUIDs.
create extension if not exists pgcrypto;

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  campaign_name text not null,
  product text not null default '',
  campaign_status text not null check (campaign_status in ('CREATED','VALIDATION_FAILED','READY','RUNNING','PAUSED','COMPLETED','STOPPED')),
  execution_mode text not null check (execution_mode in ('evaluation','live','demo')),
  is_simulated boolean not null,
  manager_email text,
  total_invitations int not null default 0,
  confirmed_count int not null default 0,
  declined_count int not null default 0,
  no_response_count int not null default 0,
  escalated_count int not null default 0,
  total_confirmed_spend bigint not null default 0,
  timing jsonb not null,
  currency text not null default 'INR',
  delivery_failures int not null default 0,
  escalation_policy text not null default 'report_as_escalated' check (escalation_policy in ('report_as_escalated','block_until_resolved')),
  summary_format text,
  run_key text unique,
  report_sent_at timestamptz,
  stop_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- never mix simulated and live records
  constraint sim_matches_mode check (is_simulated = (execution_mode <> 'live'))
);

create table public.creators (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  creator_external_id text not null,
  name text not null,
  email text not null,
  niche text,
  standard_fee bigint not null check (standard_fee > 0),
  max_approved_fee bigint not null check (max_approved_fee > 0),
  opt_out_status boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, creator_external_id),
  constraint fee_structure check (standard_fee <= max_approved_fee)
);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  invite_external_id text not null,
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  creator_id uuid not null references public.creators(id) on delete cascade,
  deliverables text not null,
  posting_deadline date not null,
  offered_fee bigint not null,
  requested_fee bigint,
  final_agreed_fee bigint,
  current_status text not null check (current_status in (
    'CREATED','VALIDATING','VALIDATION_FAILED','READY','INVITED','AWAITING_REPLY','NEGOTIATING','AWAITING_FEE_CONFIRMATION',
    'AWAITING_CLARIFICATION','REMINDER_SENT','PAUSED','ESCALATION_PENDING','CONFIRMED','DECLINED','NO_RESPONSE','ESCALATED','OPT_OUT')),
  max_counter_used boolean not null default false,
  clarification_used boolean not null default false,
  reminder_sent boolean not null default false,
  manager_email text not null,
  gmail_thread_id text,
  position int not null,
  invited_at timestamptz,
  last_outbound_at timestamptz,
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, invite_external_id),
  -- DB-level backstop for the absolute financial guardrail (can't be bypassed by an app bug)
  constraint chk_final_fee_set check (current_status <> 'CONFIRMED' or final_agreed_fee is not null)
);
create index invitations_campaign_idx on public.invitations(campaign_id, position);
create index invitations_thread_idx on public.invitations(gmail_thread_id);
create index invitations_status_idx on public.invitations(campaign_id, current_status);

-- Backstop trigger: a confirmed/offered fee may never exceed the creator's approved maximum.
create or replace function public.enforce_max_fee() returns trigger language plpgsql as $$
declare mx bigint;
begin
  select max_approved_fee into mx from public.creators where id = new.creator_id;
  if new.offered_fee > mx or coalesce(new.final_agreed_fee, 0) > mx then
    raise exception 'fee exceeds max_approved_fee for invitation %', new.invite_external_id using errcode = '23514';
  end if;
  return new;
end $$;
create trigger invitations_max_fee before insert or update on public.invitations
  for each row execute function public.enforce_max_fee();

create table public.email_messages (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  invitation_id uuid references public.invitations(id) on delete cascade,
  gmail_message_id text,
  gmail_thread_id text,
  direction text not null check (direction in ('INBOUND','OUTBOUND')),
  sender text not null,
  recipient text not null,
  subject text not null,
  body text not null default '',
  message_reference text not null,
  idempotency_key text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  processing_status text not null check (processing_status in ('SENT','PROCESSED','DEFERRED','IGNORED','FAILED','UNCERTAIN'))
);
create unique index email_messages_gmail_uidx on public.email_messages(campaign_id, gmail_message_id, direction) where gmail_message_id is not null;
create index email_messages_inv_idx on public.email_messages(invitation_id);

create table public.negotiation_events (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  invitation_id uuid not null references public.invitations(id) on delete cascade,
  event_type text not null,
  previous_status text,
  new_status text,
  extracted_fee bigint,
  decision text not null,
  reason text not null,
  created_at timestamptz not null default now()
);
create index negotiation_events_inv_idx on public.negotiation_events(invitation_id, created_at);

create table public.escalations (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  invitation_id uuid not null references public.invitations(id) on delete cascade,
  escalation_type text not null,
  original_message_reference text,
  reason text not null,
  manager_decision text,
  resolution_status text not null check (resolution_status in ('OPEN','RESOLVED')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index escalations_open_idx on public.escalations(campaign_id) where resolution_status = 'OPEN';

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references public.campaigns(id) on delete cascade,
  invitation_id uuid references public.invitations(id) on delete cascade,
  action text not null,
  actor_type text not null check (actor_type in ('SYSTEM','AI','MANAGER','CREATOR')),
  reason text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_campaign_idx on public.audit_logs(campaign_id, created_at);

-- Idempotency + webhook/message dedupe (also used for send keys).
create table public.processed_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  processed_at timestamptz not null default now(),
  processing_status text not null default 'CLAIMED',
  unique (provider, event_id)
);

-- Key/value settings: kill switch, suppression list, Gmail connection.
create table public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Atomic aggregate save: every status/fee transition + its events/audit rows commit together or not at all.
create or replace function public.save_campaign_state(payload jsonb) returns void
language plpgsql as $$
begin
  insert into public.campaigns select * from jsonb_populate_record(null::public.campaigns, payload->'campaign')
  on conflict (id) do update set
    campaign_name = excluded.campaign_name, product = excluded.product, campaign_status = excluded.campaign_status,
    manager_email = excluded.manager_email, total_invitations = excluded.total_invitations, confirmed_count = excluded.confirmed_count,
    declined_count = excluded.declined_count, no_response_count = excluded.no_response_count, escalated_count = excluded.escalated_count,
    total_confirmed_spend = excluded.total_confirmed_spend, timing = excluded.timing, delivery_failures = excluded.delivery_failures,
    escalation_policy = excluded.escalation_policy, summary_format = excluded.summary_format,
    report_sent_at = excluded.report_sent_at, stop_reason = excluded.stop_reason, updated_at = excluded.updated_at;

  insert into public.creators select * from jsonb_populate_recordset(null::public.creators, payload->'creators')
  on conflict (id) do update set opt_out_status = excluded.opt_out_status, updated_at = excluded.updated_at;

  insert into public.invitations select * from jsonb_populate_recordset(null::public.invitations, payload->'invitations')
  on conflict (id) do update set
    offered_fee = excluded.offered_fee, requested_fee = excluded.requested_fee, final_agreed_fee = excluded.final_agreed_fee,
    current_status = excluded.current_status, max_counter_used = excluded.max_counter_used, clarification_used = excluded.clarification_used,
    reminder_sent = excluded.reminder_sent, gmail_thread_id = excluded.gmail_thread_id, invited_at = excluded.invited_at,
    last_outbound_at = excluded.last_outbound_at, reminder_sent_at = excluded.reminder_sent_at, updated_at = excluded.updated_at;

  insert into public.email_messages select * from jsonb_populate_recordset(null::public.email_messages, payload->'messages')
  on conflict (id) do update set processed_at = excluded.processed_at, processing_status = excluded.processing_status;

  insert into public.negotiation_events select * from jsonb_populate_recordset(null::public.negotiation_events, payload->'events')
  on conflict (id) do nothing;

  insert into public.escalations select * from jsonb_populate_recordset(null::public.escalations, payload->'escalations')
  on conflict (id) do update set manager_decision = excluded.manager_decision, resolution_status = excluded.resolution_status, resolved_at = excluded.resolved_at;

  insert into public.audit_logs select * from jsonb_populate_recordset(null::public.audit_logs, payload->'audit')
  on conflict (id) do nothing;
end $$;

-- ---------- Row Level Security ----------
-- The server uses the service-role key (bypasses RLS). Browser/anon clients get NOTHING by default;
-- authenticated managers may read, never write, directly.
do $$
declare t text;
begin
  foreach t in array array['campaigns','creators','invitations','email_messages','negotiation_events','escalations','audit_logs','processed_webhook_events','app_settings']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  foreach t in array array['campaigns','creators','invitations','email_messages','negotiation_events','escalations','audit_logs']
  loop
    execute format('create policy "managers read %1$s" on public.%1$I for select to authenticated using (true)', t);
  end loop;
end $$;

revoke execute on function public.save_campaign_state(jsonb) from public, anon, authenticated;

-- ---------- Privileges ----------
-- New Supabase projects do not auto-grant privileges on SQL-created tables. The server (service_role) needs them;
-- browsers get read-only access to non-secret tables for authenticated managers, filtered by the RLS policies above.
grant usage on schema public to service_role, authenticated;
grant all on all tables in schema public to service_role;
grant execute on function public.save_campaign_state(jsonb) to service_role;
grant select on public.campaigns, public.creators, public.invitations, public.email_messages, public.negotiation_events, public.escalations, public.audit_logs to authenticated;
