/**
 * Real-Supabase smoke test (needs NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, optionally GEMINI_API_KEY).
 * Runs a "live-mode" campaign through SupabaseStore with the MOCK mail adapter (nothing is sent), reads the rows back,
 * probes constraints, then deletes its own test campaign. Usage: npx tsx scripts/db-smoke.ts
 */
import { createClient } from '@supabase/supabase-js';
import { MockEmailAdapter } from '../src/lib/adapters/email';
import { MockClassifier, makeLlmClassifier } from '../src/lib/ai/classifier';
import { fromJson } from '../src/lib/engine/parse-input';
import { CampaignService } from '../src/lib/services/campaign-service';
import { SupabaseStore } from '../src/lib/store/supabase';

const checks: [string, boolean, string?][] = [];
const ok = (name: string, pass: boolean, detail?: string) => { checks.push([name, pass, detail]); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!, key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  if (!url || !key) throw new Error('Supabase env vars missing');
  const db = createClient(url, key, { auth: { persistSession: false } });
  const store = new SupabaseStore();
  const email = new MockEmailAdapter();
  let sends = 0;
  const origSend = email.send.bind(email);
  email.send = async (e) => { sends++; return origSend(e); };
  const svc = new CampaignService({ store, email, classifier: makeLlmClassifier() ?? new MockClassifier(), drafter: null });

  const creators = [1, 2, 3, 4, 5].map((i) => ({ creator_id: `S${i}`, name: `Smoke ${i}`, email: `smoke${i}@example.test`, niche: 'x', standard_fee: 10000, max_fee: 12000 }));
  const invitations = creators.map((c, i) => ({ invite_id: `SMK-00${i + 1}`, creator_id: c.creator_id, campaign: 'Smoke Test Launch', deliverables: '1 reel', post_deadline: '2099-01-01', manager_email: 'mgr@example.test' }));
  const created = await svc.createCampaign(fromJson({ creators, invitations }), { mode: 'live', timing: { reminder_after_ms: 1, no_response_after_reminder_ms: 1 } });
  const id = created.campaign.campaign.id;
  ok('campaign persisted to Supabase', !!(await db.from('campaigns').select('id').eq('id', id).maybeSingle()).data);

  try {
    await svc.launch(id, { confirmLive: true });
    ok('invitations sent via mock adapter', sends === 5, `${sends} sends`);
    const replies = ['I accept the offer', 'My rate is ₹11,500', 'I charge ₹20,000 per reel', 'I need exclusivity for 3 months', 'Please do not email me again'];
    for (let i = 0; i < replies.length; i++) await svc.ingestInbound(id, { invite_id: `SMK-00${i + 1}`, body: replies[i], message_id: `smoke-${id}-${i}` });
    await svc.ingestInbound(id, { invite_id: 'SMK-001', body: 'I accept the offer', message_id: `smoke-${id}-0` }); // redelivery
    const s = await svc.mustLoad(id);
    const st = Object.fromEntries(s.invitations.map((i) => [i.invite_external_id, i.current_status]));
    ok('statuses persisted and read back', st['SMK-001'] === 'CONFIRMED' && st['SMK-002'] === 'CONFIRMED' && st['SMK-003'] === 'NEGOTIATING' && st['SMK-004'] === 'ESCALATION_PENDING' && st['SMK-005'] === 'OPT_OUT', JSON.stringify(st));
    ok('redelivered message deduped', s.events.filter((e) => e.invitation_id === s.invitations[0].id && e.event_type === 'CONFIRMED').length === 1);

    const t = await db.from('invitations').select('final_agreed_fee,offered_fee,max_counter_used').eq('campaign_id', id).eq('invite_external_id', 'SMK-003').single();
    ok('above-max request countered at max (persisted)', t.data?.offered_fee === 1200000 && t.data?.max_counter_used === true);

    const counts: Record<string, number> = {};
    for (const tb of ['creators', 'invitations', 'email_messages', 'negotiation_events', 'escalations', 'audit_logs']) {
      const r = await db.from(tb).select('id', { count: 'exact', head: true }).eq('campaign_id', id);
      counts[tb] = r.count ?? -1;
    }
    ok('rows in all child tables', counts.creators === 5 && counts.invitations === 5 && counts.email_messages > 5 && counts.negotiation_events > 0 && counts.escalations === 1 && counts.audit_logs > 10, JSON.stringify(counts));

    // DB-level guardrails, bypassing the app entirely.
    const bad = await db.from('invitations').update({ offered_fee: 99_999_999 }).eq('campaign_id', id).eq('invite_external_id', 'SMK-001');
    ok('DB rejects fee above creator max', !!bad.error && /exceeds max_approved_fee/.test(bad.error.message), bad.error?.message);
    const bad2 = await db.from('invitations').update({ current_status: 'CONFIRMED', final_agreed_fee: null }).eq('campaign_id', id).eq('invite_external_id', 'SMK-004');
    ok('DB rejects CONFIRMED without a fee', !!bad2.error);

    // Idempotency under real concurrent requests.
    const k = `smoke:${id}`;
    const wins = (await Promise.all(Array.from({ length: 25 }, () => store.claimKey('smoke', k)))).filter(Boolean).length;
    ok('25 concurrent claims of one key -> exactly 1 winner', wins === 1, `${wins} winners`);
    await db.from('processed_webhook_events').delete().eq('provider', 'smoke').eq('event_id', k);

    // Atomic save: a failing payload must roll back entirely.
    const before = (await db.from('campaigns').select('campaign_name').eq('id', id).single()).data?.campaign_name;
    const broken = await svc.mustLoad(id);
    broken.campaign.campaign_name = 'SHOULD-NOT-PERSIST';
    broken.invitations[0].offered_fee = 99_999_999;
    let threw = false;
    try { await store.saveCampaign(broken); } catch { threw = true; }
    const after = (await db.from('campaigns').select('campaign_name').eq('id', id).single()).data?.campaign_name;
    ok('failed save is atomic (rolled back)', threw && after === before, `name still "${after}"`);

    // Unauthenticated access is refused.
    const anon = await fetch(`${url}/rest/v1/campaigns?select=id&limit=1`);
    ok('no-key request refused', anon.status === 401 || anon.status === 403, `HTTP ${anon.status}`);

    // Pause/resume + reminders on persisted state.
    await svc.setKillSwitch(true, 'smoke', 'drill');
    ok('kill switch persisted in app_settings', (await store.getSetting<{ paused: boolean }>('kill_switch'))?.paused === true);
    await svc.setKillSwitch(false, 'smoke', 'done');
  } finally {
    await db.from('campaigns').delete().eq('id', id); // cascades to all children
    await db.from('processed_webhook_events').delete().like('event_id', `${id}%`);
    await db.from('app_settings').delete().in('key', ['kill_switch', 'kill_switch_log']);
    const sup = (await db.from('app_settings').select('value').eq('key', 'suppression').maybeSingle()).data?.value as string[] | undefined;
    if (sup) await db.from('app_settings').upsert({ key: 'suppression', value: sup.filter((e) => !e.endsWith('@example.test')), updated_at: new Date().toISOString() });
    const gone = await db.from('campaigns').select('id').eq('id', id).maybeSingle();
    ok('test data cleaned up', !gone.data);
  }
  const failed = checks.filter((c) => !c[1]);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
