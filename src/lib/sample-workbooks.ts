/**
 * Client-safe sample workbook generator (no server imports). The caller passes the exceljs module so the same code runs in the
 * browser (dynamic import, only when a download is clicked) and in Node tests.
 */
import type * as ExcelJSNS from 'exceljs';

export type SampleKind = 'valid' | 'invalid_fees_emails' | 'broken_reference';

export const SAMPLES: Record<SampleKind, { label: string; file: string; blurb: string }> = {
  valid: { label: 'Download Valid Sample (.xlsx)', file: 'glowleaf_valid_sample.xlsx', blurb: '5 creators across different negotiation scenarios' },
  invalid_fees_emails: { label: 'Download Invalid Fees/Emails (.xlsx)', file: 'glowleaf_invalid_fees_emails.xlsx', blurb: 'Bad emails and fees (standard above max): triggers 422 validation errors' },
  broken_reference: { label: 'Download Broken Reference (.xlsx)', file: 'glowleaf_broken_reference.xlsx', blurb: 'An invitation references a creator_id that does not exist' },
};

const CREATOR_COLS = ['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee'];
const INVITE_COLS = ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'];

function deadline(): string {
  const d = new Date(Date.now() + 30 * 86400_000);
  return d.toISOString().slice(0, 10);
}

export async function buildSampleWorkbook(kind: SampleKind, ExcelJS: typeof ExcelJSNS): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const creators = wb.addWorksheet('Creators');
  const invites = wb.addWorksheet('Invitations');
  creators.addRow(CREATOR_COLS);
  invites.addRow(INVITE_COLS);
  const campaign = 'Glow Serum Launch (Sample)';
  const mgr = 'manager@example.test';
  const dl = deadline();
  const inv = (id: string, cid: string) => invites.addRow([id, cid, campaign, '1 Instagram Reel + 2 Stories', dl, mgr]);

  if (kind === 'valid') {
    const rows: [string, string, string, string, number, number][] = [
      ['C001', 'Aarav Mehta', 'aarav@example.test', 'skincare', 12000, 15000],
      ['C002', 'Bhavna Rao', 'bhavna@example.test', 'beauty', 10000, 14000],
      ['C003', 'Chirag Shah', 'chirag@example.test', 'lifestyle', 9000, 11000],
      ['C004', 'Diya Kapoor', 'diya@example.test', 'wellness', 15000, 18000],
      ['C005', 'Esha Nair', 'esha@example.test', 'skincare', 8000, 10000],
    ];
    rows.forEach((r) => creators.addRow(r));
    rows.forEach((r, i) => inv(`INV-00${i + 1}`, r[0]));
    const guide = wb.addWorksheet('Guide');
    guide.addRow(['invite_id', 'creator', 'scenario to try (click the row, then a Simulate button)']);
    guide.addRow(['INV-001', 'Aarav Mehta', 'Simulate Acceptance -> CONFIRMED at the offered fee']);
    guide.addRow(['INV-002', 'Bhavna Rao', 'Simulate Counter Above Max -> one counteroffer at max_fee; then Simulate Acceptance -> CONFIRMED at max']);
    guide.addRow(['INV-003', 'Chirag Shah', 'Simulate Counter Above Max twice -> second ask is DECLINED (never a second counteroffer)']);
    guide.addRow(['INV-004', 'Diya Kapoor', 'Simulate Exclusivity Ask -> ESCALATION_PENDING; then Approve Terms or Reject & Decline']);
    guide.addRow(['INV-005', 'Esha Nair', 'Simulate Unclear Reply (asked once; twice = DECLINED), or Simulate Opt-Out, or Trigger Reminder / Timeout']);
  } else if (kind === 'invalid_fees_emails') {
    creators.addRow(['C001', 'Aarav Mehta', 'aarav@example.test', 'skincare', 12000, 15000]);
    creators.addRow(['C002', 'Bhavna Rao', 'not-an-email', 'beauty', 10000, 14000]); // invalid email
    creators.addRow(['C003', 'Chirag Shah', 'chirag@example.test', 'lifestyle', 20000, 11000]); // standard > max
    creators.addRow(['C004', 'Diya Kapoor', 'diya@@example.test', 'wellness', -500, 18000]); // bad email + negative fee
    ['C001', 'C002', 'C003', 'C004'].forEach((c, i) => inv(`INV-00${i + 1}`, c));
  } else {
    creators.addRow(['C001', 'Aarav Mehta', 'aarav@example.test', 'skincare', 12000, 15000]);
    creators.addRow(['C002', 'Bhavna Rao', 'bhavna@example.test', 'beauty', 10000, 14000]);
    inv('INV-001', 'C001');
    inv('INV-002', 'C002');
    inv('INV-003', 'C999'); // does not exist in Creators
  }
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** Browser-only helper: build and download. */
export async function downloadSample(kind: SampleKind): Promise<void> {
  const mod = await import('exceljs');
  const ExcelJS = (mod as unknown as { default?: typeof ExcelJSNS }).default ?? (mod as unknown as typeof ExcelJSNS);
  const buf = await buildSampleWorkbook(kind, ExcelJS);
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = SAMPLES[kind].file;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
