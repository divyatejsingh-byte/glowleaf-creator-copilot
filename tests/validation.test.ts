import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { fromJson, parseWorkbook } from '@/lib/engine/parse-input';
import { validateInput } from '@/lib/engine/validation';
import { assertTransition, canTransition } from '@/lib/engine/state-machine';
import { creators, fresh, input, invitations } from './helpers';

const codes = (r: ReturnType<typeof validateInput>) => r.errors.map((e) => e.code);

describe('validation', () => {
  it('accepts a valid file and derives product', () => {
    const r = validateInput(input());
    expect(r.ok).toBe(true);
    expect(r.product).toBe('Glow Serum');
    expect(r.invitations.map((i) => i.invite_external_id)).toEqual(['INV-001', 'INV-002']);
  });
  it('reports every fatal error at once', () => {
    const r = validateInput(fromJson({
      creators: [{ ...creators[0] }, { ...creators[0], email: 'nope', standard_fee: 5000, max_fee: 1000 }],
      invitations: [{ ...invitations[0], invite_id: 'X' }, { ...invitations[0], invite_id: 'X', creator_id: 'C999', post_deadline: 'garbage', manager_email: 'bad' }],
    }));
    expect(r.ok).toBe(false);
    for (const c of ['DUPLICATE_CREATOR_ID', 'INVALID_CREATOR_EMAIL', 'FEE_STRUCTURE', 'DUPLICATE_INVITE_ID', 'UNKNOWN_CREATOR', 'INVALID_DEADLINE', 'INVALID_MANAGER_EMAIL']) expect(codes(r)).toContain(c);
  });
  it('missing sheets / columns are fatal', () => {
    expect(codes(validateInput(fromJson({ creators })))).toContain('MISSING_SHEET');
    const noCol = validateInput(fromJson({ creators: creators.map(({ max_fee, ...c }) => c), invitations }));
    expect(codes(noCol)).toContain('MISSING_COLUMN');
  });
  it('supports Title Case aliases and a custom column map', () => {
    const r = validateInput(fromJson({
      creators: [{ 'Creator ID': 'C1', Name: 'A', Email: 'a@x.test', 'Standard Fee': '₹10,000', 'Maximum Approved Fee': 12000 }],
      invitations: [{ 'Invite ID': 'I1', 'Creator ID': 'C1', Campaign: 'Foo', Deliverables: 'x', 'Post Deadline': '31/01/2099', 'Manager Email': 'm@x.test' }],
    }));
    expect(r.ok).toBe(true);
    expect(r.creators[0].standard_fee).toBe(1000000);
    const mapped = validateInput(fromJson({ creators: [{ ref: 'C1', n: 'A', mail: 'a@x.test', f: 1, mx: 2 }], invitations: [{ i: 'I', ref: 'C1', c: 'X', d: 'y', dl: '2099-01-01', m: 'm@x.test' }],
      column_map: { ref: 'creator_id', n: 'name', mail: 'email', f: 'standard_fee', mx: 'max_fee', i: 'invite_id', c: 'campaign', d: 'deliverables', dl: 'post_deadline', m: 'manager_email' } }));
    expect(mapped.ok).toBe(true);
  });
  it('warnings do not block (past deadline, unused creator)', () => {
    const r = validateInput(input(creators, [{ ...invitations[0], post_deadline: '2001-01-01' }]));
    expect(r.ok).toBe(true);
    expect(r.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['DEADLINE_IN_PAST', 'CREATOR_NOT_INVITED']));
  });
  it('parses a real .xlsx workbook', async () => {
    const wb = new ExcelJS.Workbook();
    const c = wb.addWorksheet('Creators');
    c.addRow(Object.keys(creators[0])); creators.forEach((x) => c.addRow(Object.values(x)));
    const i = wb.addWorksheet('Invitations');
    i.addRow(Object.keys(invitations[0])); invitations.forEach((x) => i.addRow([x.invite_id, x.creator_id, x.campaign, x.deliverables, new Date('2099-01-31'), x.manager_email]));
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const r = validateInput(await parseWorkbook(buf));
    expect(r.ok).toBe(true);
    expect(r.invitations[0].posting_deadline).toBe('2099-01-31');
  });
});

describe('validation failure blocks the whole campaign', () => {
  it('contacts no creator, preserves report, notifies manager only', async () => {
    const { svc } = fresh();
    const r = await svc.createCampaign(fromJson({ creators, invitations: [{ ...invitations[0] }, { ...invitations[1], creator_id: 'NOPE' }] }), { mode: 'evaluation' });
    expect(r.validation?.ok).toBe(false);
    const s = r.campaign;
    expect(s.campaign.campaign_status).toBe('VALIDATION_FAILED');
    expect(s.messages.every((m) => m.recipient === 'mgr@glowleaf.test')).toBe(true);
    expect(s.audit.find((a) => a.action === 'VALIDATION_FAILED')?.metadata).toHaveProperty('errors');
    await expect(svc.launch(s.campaign.id)).rejects.toThrow();
  });
});

describe('state machine', () => {
  it('rejects illegal transitions and finals are terminal', () => {
    expect(canTransition('AWAITING_REPLY', 'CONFIRMED')).toBe(true);
    expect(() => assertTransition('CONFIRMED', 'NEGOTIATING')).toThrow();
    expect(() => assertTransition('DECLINED', 'CONFIRMED')).toThrow();
    expect(() => assertTransition('READY', 'CONFIRMED')).toThrow();
  });
});
