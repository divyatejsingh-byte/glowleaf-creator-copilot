/**
 * Migration test on an embedded PostgreSQL (PGlite, PG 17) — NOT a Supabase project.
 * Verifies schema, constraints, triggers, RLS semantics and the atomic save function in real Postgres.
 * Supabase-specific pieces (auth schema, PostgREST, supabase-js store, real concurrency across connections) are NOT covered.
 */
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CampaignState } from '@/lib/types';
import { fresh, input } from './helpers';

let db: PGlite;
let state: CampaignState;

const TABLES = ['campaigns', 'creators', 'invitations', 'email_messages', 'negotiation_events', 'escalations', 'audit_logs', 'processed_webhook_events', 'app_settings'];
const save = (s: CampaignState) => db.query('select public.save_campaign_state($1::jsonb)', [JSON.stringify(s)]);
const count = async (t: string) => Number(((await db.query<{ n: string }>(`select count(*)::int as n from public.${t}`)).rows[0] as { n: number | string }).n);

beforeAll(async () => {
  db = new PGlite();
  // Supabase provides these roles; plain Postgres does not.
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin;`);
  const sql = readFileSync('supabase/migrations/0001_init.sql', 'utf8').replace(/create extension if not exists pgcrypto;/i, '');
  await db.exec(sql);
  // Mimic Supabase default grants (RLS, not GRANT, is the protection).
  await db.exec(`grant usage on schema public to anon, authenticated; grant select, insert, update, delete on all tables in schema public to anon, authenticated; grant execute on all functions in schema public to anon, authenticated;`);
  // Re-apply the migration's explicit revoke (grant above re-opened it, as Supabase's defaults would before the migration ran).
  await db.exec(`revoke execute on function public.save_campaign_state(jsonb) from public, anon, authenticated;`);

  // A realistic aggregate produced by the real service: confirmed, declined, escalated, opt-out, with events/audit/messages.
  const { svc } = fresh();
  const creators = [1, 2, 3, 4].map((i) => ({ creator_id: `C${i}`, name: `N${i}`, email: `c${i}@x.test`, niche: 'x', standard_fee: 10000, max_fee: 12000 }));
  const invs = [1, 2, 3, 4].map((i) => ({ invite_id: `INV-00${i}`, creator_id: `C${i}`, campaign: 'Glow', deliverables: 'x', post_deadline: '2099-01-01', manager_email: 'm@x.test' }));
  const id = (await svc.createCampaign(input(creators, invs), { mode: 'evaluation' })).campaign.campaign.id;
  await svc.launch(id);
  await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept' });
  await svc.ingestInbound(id, { invite_id: 'INV-002', body: 'Not interested' });
  await svc.ingestInbound(id, { invite_id: 'INV-003', body: 'I need exclusivity' });
  await svc.ingestInbound(id, { invite_id: 'INV-004', body: 'unsubscribe me' });
  state = await svc.mustLoad(id);
}, 60_000);

describe('schema', () => {
  it('creates every table, with RLS enabled on all', async () => {
    const t = await db.query<{ tablename: string; rowsecurity: boolean }>(`select tablename, rowsecurity from pg_tables where schemaname='public' order by 1`);
    expect(t.rows.map((r) => r.tablename).sort()).toEqual([...TABLES].sort());
    expect(t.rows.every((r) => r.rowsecurity)).toBe(true);
  });

  it('has the expected foreign keys and unique constraints', async () => {
    const fk = await db.query<{ c: string }>(`select conrelid::regclass || ' -> ' || confrelid::regclass as c from pg_constraint where contype='f' and connamespace='public'::regnamespace`);
    expect(fk.rows.map((r) => r.c)).toEqual(expect.arrayContaining(['creators -> campaigns', 'invitations -> campaigns', 'invitations -> creators', 'email_messages -> campaigns', 'email_messages -> invitations', 'negotiation_events -> invitations', 'escalations -> invitations', 'audit_logs -> campaigns']));
    const uq = await db.query<{ d: string }>(`select pg_get_constraintdef(oid) as d from pg_constraint where contype='u' and connamespace='public'::regnamespace`);
    const defs = uq.rows.map((r) => r.d).join(' | ');
    expect(defs).toContain('UNIQUE (campaign_id, creator_external_id)');
    expect(defs).toContain('UNIQUE (campaign_id, invite_external_id)');
    expect(defs).toContain('UNIQUE (provider, event_id)');
  });

  it('stores money as bigint minor units', async () => {
    const c = await db.query<{ column_name: string; data_type: string }>(`select column_name, data_type from information_schema.columns where table_schema='public' and column_name in ('standard_fee','max_approved_fee','offered_fee','requested_fee','final_agreed_fee','total_confirmed_spend','extracted_fee')`);
    expect(c.rows.length).toBe(7);
    expect(c.rows.every((r) => r.data_type === 'bigint')).toBe(true);
  });
});

describe('save_campaign_state (atomic aggregate save)', () => {
  it('persists campaign, creators, invitations, messages, events, escalations and audit logs', async () => {
    await save(state);
    expect(await count('campaigns')).toBe(1);
    expect(await count('creators')).toBe(4);
    expect(await count('invitations')).toBe(4);
    expect(await count('email_messages')).toBe(state.messages.length);
    expect(await count('negotiation_events')).toBe(state.events.length);
    expect(await count('escalations')).toBe(state.escalations.length);
    expect(await count('audit_logs')).toBe(state.audit.length);
    const s = await db.query<{ invite_external_id: string; current_status: string; final_agreed_fee: string | null }>(`select invite_external_id, current_status, final_agreed_fee from public.invitations order by position`);
    expect(s.rows.map((r) => [r.invite_external_id, r.current_status, r.final_agreed_fee === null ? null : Number(r.final_agreed_fee)])).toEqual(
      state.invitations.map((i) => [i.invite_external_id, i.current_status, i.final_agreed_fee]),
    );
  });

  it('is idempotent and applies updates (status transition) in place', async () => {
    await save(state);
    expect(await count('invitations')).toBe(4);
    const next = structuredClone(state);
    next.campaign.report_sent_at = new Date().toISOString();
    next.campaign.campaign_status = 'COMPLETED';
    await save(next);
    const c = await db.query<{ campaign_status: string }>(`select campaign_status from public.campaigns`);
    expect(c.rows[0].campaign_status).toBe('COMPLETED');
    expect(await count('audit_logs')).toBe(state.audit.length); // audit rows are append-only (no duplicates)
  });

  it('is ATOMIC: one bad row rolls back the whole save', async () => {
    await save(state);
    const bad = structuredClone(state);
    bad.campaign.campaign_name = 'SHOULD NOT PERSIST';
    bad.invitations[1].current_status = 'NOT_A_STATUS' as never;
    await expect(save(bad)).rejects.toThrow();
    const c = await db.query<{ campaign_name: string }>(`select campaign_name from public.campaigns`);
    expect(c.rows[0].campaign_name).not.toBe('SHOULD NOT PERSIST');
  });

  it('DB-level max-fee backstop rejects a fee above the creator max (even if app code were bypassed)', async () => {
    await save(state);
    const bad = structuredClone(state);
    bad.invitations[0].offered_fee = bad.creators.find((c) => c.id === bad.invitations[0].creator_id)!.max_approved_fee + 1;
    await expect(save(bad)).rejects.toThrow(/exceeds max_approved_fee/);
    const bad2 = structuredClone(state);
    bad2.invitations[0].final_agreed_fee = 99_999_999;
    await expect(save(bad2)).rejects.toThrow(/exceeds max_approved_fee/);
    await expect(db.query(`update public.invitations set offered_fee = 999999999 where invite_external_id='INV-001'`)).rejects.toThrow(/exceeds max_approved_fee/);
  });
});

describe('constraints', () => {
  it('rejects CONFIRMED without a final fee, bad fee structure, and sim/live mixing', async () => {
    await save(state);
    await expect(db.query(`update public.invitations set current_status='CONFIRMED', final_agreed_fee=null where invite_external_id='INV-002'`)).rejects.toThrow();
    await expect(db.query(`update public.creators set standard_fee = max_approved_fee + 1 where creator_external_id='C1'`)).rejects.toThrow();
    await expect(db.query(`update public.campaigns set is_simulated = false`)).rejects.toThrow(); // evaluation campaign cannot be flagged live
  });

  it('rejects duplicate external ids per campaign and orphan rows', async () => {
    await save(state);
    await expect(db.query(`insert into public.invitations (invite_external_id,campaign_id,creator_id,deliverables,posting_deadline,offered_fee,current_status,manager_email,position)
      select invite_external_id,campaign_id,creator_id,deliverables,posting_deadline,offered_fee,'READY',manager_email,99 from public.invitations limit 1`)).rejects.toThrow(/duplicate key|unique/i);
    await expect(db.query(`insert into public.invitations (invite_external_id,campaign_id,creator_id,deliverables,posting_deadline,offered_fee,current_status,manager_email,position)
      values ('X', gen_random_uuid(), gen_random_uuid(),'d','2099-01-01',1,'READY','m@x.test',0)`)).rejects.toThrow(/foreign key/i);
  });

  it('cascades deletes from campaign to all children', async () => {
    await save(state);
    await db.query(`delete from public.campaigns`);
    for (const t of ['creators', 'invitations', 'email_messages', 'negotiation_events', 'escalations', 'audit_logs']) expect(await count(t)).toBe(0);
  });
});

describe('idempotency keys', () => {
  it('under 25 concurrent claims of the same key exactly one wins (unique constraint)', async () => {
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => db.query(`insert into public.processed_webhook_events(provider,event_id) values ('send','camp:INV-001:CONFIRMATION')`)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected' && /duplicate key|unique/i.test(String((r as PromiseRejectedResult).reason)))).toHaveLength(24);
  });
});

describe('row level security', () => {
  it('anonymous clients see nothing and cannot write; authenticated managers can read but not write', async () => {
    await save(state);
    await db.exec('set role anon');
    try {
      for (const t of TABLES) expect(await count(t), `anon ${t}`).toBe(0);
      await expect(db.query(`insert into public.app_settings(key,value) values ('k','{}')`)).rejects.toThrow(/row-level security/);
      await expect(db.query(`select public.save_campaign_state('{}'::jsonb)`)).rejects.toThrow(/permission denied/);
    } finally { await db.exec('reset role'); }
    await db.exec('set role authenticated');
    try {
      expect(await count('invitations')).toBe(4);
      expect(await count('app_settings')).toBe(0); // settings (kill switch, Gmail token) are never readable by browsers
      expect(await count('processed_webhook_events')).toBe(0);
      await expect(db.query(`insert into public.campaigns(campaign_name,campaign_status,execution_mode,is_simulated,timing) values ('x','READY','live',false,'{}')`)).rejects.toThrow(/row-level security/);
      await expect(db.query(`update public.invitations set current_status='CONFIRMED'`)).resolves.toMatchObject({ affectedRows: 0 }); // no UPDATE policy -> nothing changes
    } finally { await db.exec('reset role'); }
    const still = await db.query<{ n: number }>(`select count(*)::int n from public.invitations where current_status='CONFIRMED'`);
    expect(still.rows[0].n).toBe(state.invitations.filter((i) => i.current_status === 'CONFIRMED').length);
  });
});
