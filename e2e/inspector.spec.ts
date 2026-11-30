import { expect, test, type Page } from '@playwright/test';

async function openUpload(page: Page) {
  await page.goto('/');
  await page.getByRole('tab', { name: /Upload Campaign/ }).click();
}

/** Click a sample download button and return the saved file path. */
async function download(page: Page, name: string) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
  return { path: (await dl.path())!, filename: dl.suggestedFilename() };
}

async function loadValidSample(page: Page) {
  await openUpload(page);
  const f = await download(page, 'Download Valid Sample (.xlsx)');
  await page.locator('input[type=file]').setInputFiles(f.path);
  await expect(page.getByText('SIMULATED (evaluation)')).toBeVisible();
  await expect(page.getByRole('row', { name: /Aarav Mehta/ })).toBeVisible();
}

const row = (page: Page, who: string) => page.getByRole('row', { name: new RegExp(who) });
const drawer = (page: Page) => page.getByRole('dialog');

test('three sample workbooks download with the requested names', async ({ page }) => {
  await openUpload(page);
  expect((await download(page, 'Download Valid Sample (.xlsx)')).filename).toBe('glowleaf_valid_sample.xlsx');
  expect((await download(page, 'Download Invalid Fees/Emails (.xlsx)')).filename).toBe('glowleaf_invalid_fees_emails.xlsx');
  expect((await download(page, 'Download Broken Reference (.xlsx)')).filename).toBe('glowleaf_broken_reference.xlsx');
});

test('invalid fees/emails sample re-uploads into a blocked campaign with validation errors', async ({ page }) => {
  await openUpload(page);
  const f = await download(page, 'Download Invalid Fees/Emails (.xlsx)');
  await page.locator('input[type=file]').setInputFiles(f.path);
  await expect(page.getByText('Campaign blocked — no creator was contacted')).toBeVisible();
  await expect(page.getByText(/Invalid creator email "not-an-email"/)).toBeVisible();
  await expect(page.getByText(/standard_fee \(20000\) exceeds max_fee \(11000\)/)).toBeVisible();
});

test('broken reference sample is blocked with an unknown creator_id error', async ({ page }) => {
  await openUpload(page);
  const f = await download(page, 'Download Broken Reference (.xlsx)');
  await page.locator('input[type=file]').setInputFiles(f.path);
  await expect(page.getByText('Campaign blocked — no creator was contacted')).toBeVisible();
  await expect(page.getByText(/unknown creator_id "C999"/)).toBeVisible();
});

test('valid sample: inspector shows thread, classifier JSON vs rule decision, and Simulate Acceptance updates table + summary live', async ({ page }) => {
  await loadValidSample(page);
  // SLA indicator on an active campaign names its pending dependencies
  await expect(page.getByText(/SLA · .*elapsed/)).toBeVisible();
  await expect(page.getByText(/Waiting on 5 creator replies pending/)).toBeVisible();
  await expect(page.getByText(/audit events/)).toBeVisible();

  await row(page, 'Aarav Mehta').click();
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).getByText('[INV-001] Glowleaf Creator Collaboration')).toBeVisible(); // thread
  await expect(drawer(page).getByText('No creator reply yet')).toBeVisible();

  await drawer(page).getByRole('button', { name: 'Simulate Acceptance' }).click();
  await expect(drawer(page).getByText('"intent": "ACCEPTANCE"')).toBeVisible(); // classifier output
  await expect(drawer(page).getByText('Rules engine decision')).toBeVisible();
  await expect(drawer(page).getByText(/Decision: CONFIRM/)).toBeVisible();
  await expect(drawer(page).getByText('[INV-001] Confirmed: Glowleaf Creator Collaboration')).toBeVisible();
  // terminal now: simulator hidden
  await expect(drawer(page).getByRole('button', { name: 'Simulate Acceptance' })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
  await expect(row(page, 'Aarav Mehta')).toContainText('CONFIRMED');
  await expect(page.getByLabel('Creator outreach summary text')).toHaveValue(/INV-001 \| CONFIRMED \| 12000/);
  await expect(page.getByText(/Waiting on 4 creator replies pending/)).toBeVisible();
});

test('counter above max, then acceptance: one counter at max, confirmed at max', async ({ page }) => {
  await loadValidSample(page);
  await row(page, 'Bhavna Rao').click();
  await drawer(page).getByRole('button', { name: 'Simulate Counter Above Max' }).click();
  await expect(drawer(page).getByText(/Decision: COUNTER_AT_MAX/)).toBeVisible();
  await expect(drawer(page).getByText('NEGOTIATING', { exact: true })).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Simulate Acceptance' }).click();
  await expect(drawer(page).getByText('CONFIRMED', { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Creator outreach summary text')).toHaveValue(/INV-002 \| CONFIRMED \| 14000/);
});

test('exclusivity ask escalates; Approve Terms resolves it to CONFIRMED', async ({ page }) => {
  await loadValidSample(page);
  await row(page, 'Diya Kapoor').click();
  await drawer(page).getByRole('button', { name: 'Simulate Exclusivity Ask' }).click();
  await expect(drawer(page).getByText('Manager resolution')).toBeVisible();
  await expect(drawer(page).getByText('"intent": "EXCLUSIVITY_REQUEST"')).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Approve Terms' }).click();
  await expect(drawer(page).getByText('Manager resolution')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(row(page, 'Diya Kapoor')).toContainText('CONFIRMED');
  await expect(page.getByLabel('Creator outreach summary text')).toHaveValue(/INV-004 \| CONFIRMED \| 15000/);
});

test('Reject & Decline resolves an escalation as DECLINED', async ({ page }) => {
  await loadValidSample(page);
  await row(page, 'Diya Kapoor').click();
  await drawer(page).getByRole('button', { name: 'Simulate Exclusivity Ask' }).click();
  await drawer(page).getByRole('button', { name: 'Reject & Decline' }).click();
  await page.keyboard.press('Escape');
  await expect(row(page, 'Diya Kapoor')).toContainText('DECLINED');
});

test('unclear reply, opt-out and timer triggers behave per the rules', async ({ page }) => {
  await loadValidSample(page);
  await row(page, 'Chirag Shah').click();
  await drawer(page).getByRole('button', { name: 'Simulate Unclear Reply' }).click();
  await expect(drawer(page).getByText(/Decision: ASK_CLARIFICATION/)).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Simulate Opt-Out' }).click();
  await expect(drawer(page).getByText(/Decision: OPT_OUT/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row(page, 'Chirag Shah')).toContainText('OPT OUT'); // internal OPT_OUT kept in the UI

  await row(page, 'Esha Nair').click();
  await drawer(page).getByRole('button', { name: 'Trigger Reminder / Timeout' }).click();
  await expect(drawer(page).getByText('REMINDER SENT')).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Trigger Reminder / Timeout' }).click();
  await expect(drawer(page).getByText('NO RESPONSE', { exact: true }).first()).toBeVisible();
  await expect(drawer(page).getByRole('button', { name: 'Trigger Reminder / Timeout' })).toHaveCount(0);
});

test('finishing every invitation sends the report and the SLA pill states the finish time', async ({ page }) => {
  await loadValidSample(page);
  for (const who of ['Aarav Mehta', 'Bhavna Rao', 'Chirag Shah', 'Diya Kapoor', 'Esha Nair']) {
    await row(page, who).click();
    await drawer(page).getByRole('button', { name: 'Simulate Opt-Out' }).click();
    await expect(drawer(page).getByText(/Decision: OPT_OUT/)).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await expect(page.getByText(/SLA · Finished in .*within 2h SLA/)).toBeVisible();
  await expect(page.getByText('Report sent')).toBeVisible();
  await expect(page.getByLabel('Creator outreach summary text')).toHaveValue(/INV-005 \| DECLINED \|$/);
});

test('simulator is not offered for the finished demo campaign (terminal invitations), but the inspector still opens', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Run demo' }).click();
  await expect(page.getByText('SIMULATED (demo)')).toBeVisible();
  await row(page, 'Aarav Mehta').click();
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).getByText('Classifier output vs. rule decision')).toBeVisible();
  await expect(drawer(page).getByRole('button', { name: 'Simulate Acceptance' })).toHaveCount(0);
});
