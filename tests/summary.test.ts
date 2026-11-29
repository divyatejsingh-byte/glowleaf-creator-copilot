import { describe, expect, it } from 'vitest';
import { buildSummaryText, resolveSummaryFormat } from '@/lib/engine/summary';
import type { CampaignState, InvitationStatus } from '@/lib/types';
import { fresh, input } from './helpers';

const STATUSES: InvitationStatus[] = ['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED', 'OPT_OUT'];

/** 5 invitations in a deliberately non-alphabetical input order with non-sequential ids. */
async function stateWith(statuses: InvitationStatus[], fee = 1200000): Promise<CampaignState> {
  const { svc } = fresh();
  const ids = ['INV-009', 'INV-002', 'X-77', 'INV-005', 'INV-001'];
  const creators = ids.map((_, i) => ({ creator_id: `C${i}`, name: `N${i}`, email: `c${i}@x.test`, standard_fee: 10000, max_fee: 15000 }));
  const invs = ids.map((id, i) => ({ invite_id: id, creator_id: `C${i}`, campaign: 'Glow', deliverables: 'x', post_deadline: '2099-01-01', manager_email: 'm@x.test' }));
  const r = await svc.createCampaign(input(creators as never, invs as never), { mode: 'evaluation' });
  const s = r.campaign;
  s.invitations.forEach((inv, i) => {
    inv.current_status = statuses[i];
    inv.final_agreed_fee = statuses[i] === 'CONFIRMED' ? fee : null;
  });
  return s;
}

describe('summary contract', () => {
  it('legacy profile (default): original spec format', async () => {
    const s = await stateWith(STATUSES);
    expect(buildSummaryText(s)).toBe(['INV-009 | CONFIRMED | 12000', 'INV-002 | DECLINED |', 'X-77 | NO RESPONSE |', 'INV-005 | ESCALATED |', 'INV-001 | DECLINED |'].join('\n'));
  });

  it('dash profile: latest format (underscored labels, "-" for no fee)', async () => {
    const s = await stateWith(STATUSES);
    expect(buildSummaryText(s, 'dash')).toBe(['INV-009 | CONFIRMED | 12000', 'INV-002 | DECLINED | -', 'X-77 | NO_RESPONSE | -', 'INV-005 | ESCALATED | -', 'INV-001 | DECLINED | -'].join('\n'));
  });

  it('per-campaign summary_format is honoured', async () => {
    const s = await stateWith(STATUSES);
    s.campaign.summary_format = 'dash';
    expect(buildSummaryText(s).split('\n')[1]).toBe('INV-002 | DECLINED | -');
  });

  it('every invitation exactly once, original ids, original input order', async () => {
    const s = await stateWith(STATUSES);
    for (const f of ['legacy', 'dash']) {
      const lines = buildSummaryText(s, f).split('\n');
      expect(lines.map((l) => l.split(' | ')[0])).toEqual(['INV-009', 'INV-002', 'X-77', 'INV-005', 'INV-001']);
      expect(new Set(lines).size).toBe(5);
    }
  });

  it('no markdown, no prose, no trailing/leading whitespace, no doubled spaces; deterministic', async () => {
    const s = await stateWith(STATUSES);
    for (const f of ['legacy', 'dash']) {
      const a = buildSummaryText(s, f), b = buildSummaryText(structuredClone(s), f);
      expect(a).toBe(b);
      expect(a).not.toMatch(/```|\*\*|#|\t|  /);
      for (const line of a.split('\n')) {
        expect(line).toBe(line.trim());
        expect(line).toMatch(/^\S+ \| [A-Z_ ]+ \|( \S+)?$/);
      }
      expect(a.endsWith('\n')).toBe(false);
    }
  });

  it.each(STATUSES)('status %s: only CONFIRMED carries a fee; the fee is the agreed one', async (st) => {
    const s = await stateWith([st, st, st, st, st], 1150000);
    const line = buildSummaryText(s, 'dash').split('\n')[0];
    expect(line.endsWith(st === 'CONFIRMED' ? ' | 11500' : ' | -')).toBe(true);
  });

  it('decimal fees keep exact value; CONFIRMED without a fee never prints a made-up number', async () => {
    const s = await stateWith(['CONFIRMED', 'DECLINED', 'DECLINED', 'DECLINED', 'DECLINED'], 1250050);
    expect(buildSummaryText(s).split('\n')[0]).toBe('INV-009 | CONFIRMED | 12500.50');
  });

  it('custom profile via SUMMARY_FORMAT_JSON', async () => {
    process.env.SUMMARY_FORMAT_JSON = JSON.stringify({ empty_fee: 'n/a', labels: { OPT_OUT: 'OPTED-OUT' } });
    try {
      expect(resolveSummaryFormat('custom').name).toBe('custom');
      const s = await stateWith(STATUSES);
      expect(buildSummaryText(s, 'custom').split('\n')[4]).toBe('INV-001 | OPTED-OUT | n/a');
    } finally { delete process.env.SUMMARY_FORMAT_JSON; }
  });

  it('the emailed report uses exactly the configured format end-to-end', async () => {
    const { svc } = fresh();
    const r = await svc.createCampaign(input(), { mode: 'evaluation', summaryFormat: 'dash', timing: { reminder_after_ms: 1, no_response_after_reminder_ms: 1 } });
    const id = r.campaign.campaign.id;
    await svc.launch(id);
    await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'I accept' });
    await svc.tick(id, new Date(Date.now() + 5000));
    await svc.tick(id, new Date(Date.now() + 10000));
    const s = await svc.mustLoad(id);
    const mail = s.messages.find((m) => m.message_reference === 'MANAGER_SUMMARY')!;
    expect(mail.subject).toBe('Creator outreach summary');
    expect(mail.body).toBe('INV-001 | CONFIRMED | 10000\nINV-002 | NO_RESPONSE | -');
  });

  it('OPT_OUT is reported as DECLINED (contract has no OPT OUT row) but the internal status is untouched', async () => {
    const s = await stateWith(['OPT_OUT', 'OPT_OUT', 'OPT_OUT', 'OPT_OUT', 'OPT_OUT']);
    for (const f of ['legacy', 'dash']) expect(buildSummaryText(s, f)).not.toMatch(/OPT/);
    expect(buildSummaryText(s, 'legacy').split('\n')[0]).toBe('INV-009 | DECLINED |');
    expect(buildSummaryText(s, 'dash').split('\n')[0]).toBe('INV-009 | DECLINED | -');
    expect(s.invitations.every((i) => i.current_status === 'OPT_OUT')).toBe(true); // buildSummaryText must not mutate state
  });

  it('only the four contract labels ever appear in the report, with no trailing hyphen/space in legacy', async () => {
    const s = await stateWith(STATUSES);
    const lines = buildSummaryText(s).split('\n');
    for (const l of lines) expect(l).toMatch(/^\S+ \| (CONFIRMED \| \d+|DECLINED \||NO RESPONSE \||ESCALATED \|)$/);
    expect(lines.every((l) => !l.endsWith('-') && !l.endsWith(' '))).toBe(true);
  });

  it('end to end: an opted-out creator is DECLINED in the emailed report and OPT_OUT in the stored invitation/API view', async () => {
    const { svc } = fresh();
    const r = await svc.createCampaign(input(), { mode: 'evaluation' });
    const id = r.campaign.campaign.id;
    await svc.launch(id);
    await svc.ingestInbound(id, { invite_id: 'INV-001', body: 'Please do not email me again. Unsubscribe.' });
    await svc.ingestInbound(id, { invite_id: 'INV-002', body: 'I accept' });
    const st = await svc.mustLoad(id);
    expect(st.messages.find((m) => m.message_reference === 'MANAGER_SUMMARY')?.body).toBe('INV-001 | DECLINED |\nINV-002 | CONFIRMED | 8000');
    expect(st.invitations[0].current_status).toBe('OPT_OUT');
    const { view } = await import('@/lib/services/view');
    const v = view(st);
    expect(v.invitations[0].status).toBe('OPT_OUT');
    expect(v.summary_text).toBe('INV-001 | DECLINED |\nINV-002 | CONFIRMED | 8000');
    expect(v.summary_email?.body).toBe(v.summary_text);
  });
});
