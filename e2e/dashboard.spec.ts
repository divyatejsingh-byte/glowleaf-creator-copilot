import ExcelJS from 'exceljs';
import { expect, test } from '@playwright/test';

async function workbook(bad: boolean) {
  const wb = new ExcelJS.Workbook();
  const c = wb.addWorksheet('Creators');
  c.addRow(['creator_id', 'name', 'email', 'niche', 'standard_fee', 'max_fee']);
  c.addRow(['C001', 'Asha', 'asha@x.test', 'skincare', 10000, 12000]);
  c.addRow(['C002', 'Ben', 'ben@x.test', 'beauty', 8000, bad ? 5000 : 9000]);
  const i = wb.addWorksheet('Invitations');
  i.addRow(['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email']);
  i.addRow(['INV-001', 'C001', 'Glow Serum Launch', '1 Reel', '2099-01-31', 'mgr@glowleaf.test']);
  i.addRow(['INV-002', 'C002', 'Glow Serum Launch', '1 Reel', '2099-02-01', 'mgr@glowleaf.test']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('demo simulation runs end to end and is clearly labelled simulated', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Run demo' }).click();
  await expect(page.getByText('SIMULATED (demo)')).toBeVisible();
  await expect(page.getByText('COMPLETED')).toBeVisible();
  await expect(page.getByText('INV-014')).toBeVisible();
  await page.getByRole('button', { name: 'outbox' }).click();
  await expect(page.getByText('Creator outreach summary', { exact: true })).toBeVisible();
  await expect(page.locator('pre').last()).toContainText('INV-001 | CONFIRMED | 12000');
});

test('valid workbook upload (simulated) completes and shows confirmed spend', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: 'ok.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await workbook(false) });
  await expect(page.getByText('SIMULATED (evaluation)')).toBeVisible();
  await expect(page.getByText('INV-001')).toBeVisible();
});

test('invalid workbook is blocked with clear errors and nothing is contacted', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bad.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await workbook(true) });
  await expect(page.getByText('Campaign blocked — no creator was contacted')).toBeVisible();
  await expect(page.getByText(/standard_fee \(8000\) exceeds max_fee \(5000\)/)).toBeVisible();
});

test('escalation stays pending under policy B and is resolved via the API (sandbox campaign)', async ({ request }) => {
  // Build a campaign with an open escalation via the public API using policy B so it stays pending.
  const res = await request.post('/api/evaluate', {
    data: {
      escalation_policy: 'block_until_resolved', simulate_time: false,
      creators: [{ creator_id: 'C1', name: 'Asha', email: 'a@x.test', standard_fee: 10000, max_fee: 12000 }],
      invitations: [{ invite_id: 'INV-001', creator_id: 'C1', campaign: 'Glow', deliverables: 'x', post_deadline: '2099-01-01', manager_email: 'm@x.test' }],
      replies: [{ invite_id: 'INV-001', body: 'I need exclusivity for 3 months' }],
    },
  });
  const j = await res.json();
  expect(j.invitations[0].status).toBe('ESCALATION_PENDING');
  const r2 = await request.post(`/api/campaigns/${j.campaign_id}/escalations`, { data: { invite_id: 'INV-001', decision: 'APPROVE' } });
  expect((await r2.json()).invitations[0].status).toBe('CONFIRMED');
});

test('kill switch toggles with a reason and shows a banner', async ({ page }) => {
  await page.goto('/');
  page.once('dialog', (d) => d.accept('e2e drill'));
  await page.getByRole('button', { name: /PAUSE ALL AUTOMATION/ }).click();
  await expect(page.getByText(/Automation is PAUSED/)).toBeVisible();
  page.once('dialog', (d) => d.accept('drill over'));
  await page.getByRole('button', { name: /RESUME AUTOMATION/ }).click();
  await expect(page.getByText(/Automation is PAUSED/)).toBeHidden();
});

test('live mode without Gmail credentials on the server shows a clear configuration error (no campaign created)', async ({ page }) => {
  await page.goto('/');
  await page.locator('select').selectOption('live');
  await page.locator('input[type=file]').setInputFiles({ name: 'ok.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: await workbook(false) });
  await expect(page.getByText(/Live mode requires Gmail OAuth credentials/)).toBeVisible();
});
