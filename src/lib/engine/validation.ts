import { parseMoney } from '../money';
import { canonicalizeRow, normHeader, type RawInput, type RawRow } from './parse-input';

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  sheet?: 'Creators' | 'Invitations';
  row?: number; // 1-based sheet row (header = row 1)
  field?: string;
  message: string;
}

export interface ValidCreator {
  creator_external_id: string; name: string; email: string; niche: string | null; standard_fee: number; max_approved_fee: number;
}
export interface ValidInvitation {
  invite_external_id: string; creator_external_id: string; campaign: string; product: string | null;
  deliverables: string; posting_deadline: string; manager_email: string; position: number;
}
export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  creators: ValidCreator[];
  invitations: ValidInvitation[];
  campaign_name: string | null;
  product: string | null;
  manager_email: string | null;
}

const EMAIL_RE = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]{2,}$/;
export const isEmail = (s: unknown): s is string => typeof s === 'string' && EMAIL_RE.test(s.trim());

const REQ_CREATOR_COLS = ['creator_id', 'name', 'email', 'standard_fee', 'max_fee'];
const REQ_INVITE_COLS = ['invite_id', 'creator_id', 'campaign', 'deliverables', 'post_deadline', 'manager_email'];

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

export function parseDate(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return new Date(Math.round((v - 25569) * 86400_000)).toISOString().slice(0, 10); // Excel serial
  }
  const s = str(v);
  if (!s) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  let y: number, m: number, d: number;
  if (iso) [y, m, d] = [+iso[1], +iso[2], +iso[3]];
  else if (dmy) [y, m, d] = [+dmy[3], +dmy[2], +dmy[1]];
  else {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** "Glow Serum Launch" -> "Glow Serum" */
export const deriveProduct = (campaign: string) =>
  campaign.replace(/\b(launch|campaign|collab(oration)?|promo(tion)?|drop)\b\s*$/i, '').trim() || campaign;

export function validateInput(input: RawInput, now = new Date()): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (i: Omit<ValidationIssue, 'severity'>) => errors.push({ severity: 'error', ...i });
  const warn = (i: Omit<ValidationIssue, 'severity'>) => warnings.push({ severity: 'warning', ...i });
  const empty: ValidationResult = { ok: false, errors, warnings, creators: [], invitations: [], campaign_name: null, product: null, manager_email: null };

  const { creators: rawC, invitations: rawI } = input.sheets;
  if (!rawC) err({ code: 'MISSING_SHEET', sheet: 'Creators', message: 'Required sheet "Creators" is missing.' });
  if (!rawI) err({ code: 'MISSING_SHEET', sheet: 'Invitations', message: 'Required sheet "Invitations" is missing.' });

  const cRows = (rawC ?? []).map((r) => canonicalizeRow(r, input.columnMap));
  const iRows = (rawI ?? []).map((r) => canonicalizeRow(r, input.columnMap));

  const checkCols = (rows: RawRow[], req: string[], sheet: 'Creators' | 'Invitations') => {
    const present = new Set<string>();
    rows.forEach((r) => Object.keys(r).forEach((k) => present.add(k)));
    for (const c of req) if (rows.length > 0 && !present.has(c)) err({ code: 'MISSING_COLUMN', sheet, field: c, message: `Required column "${c}" is missing in sheet "${sheet}".` });
  };
  if (rawC) {
    if (cRows.length === 0) err({ code: 'EMPTY_SHEET', sheet: 'Creators', message: 'Sheet "Creators" has no data rows.' });
    checkCols(cRows, REQ_CREATOR_COLS, 'Creators');
  }
  if (rawI) {
    if (iRows.length === 0) err({ code: 'EMPTY_SHEET', sheet: 'Invitations', message: 'Sheet "Invitations" has no data rows.' });
    checkCols(iRows, REQ_INVITE_COLS, 'Invitations');
  }
  if (errors.length) return empty;

  // ---- Creators ----
  const creators: ValidCreator[] = [];
  const seenC = new Map<string, number>();
  const seenEmail = new Map<string, string>();
  cRows.forEach((r, idx) => {
    const row = idx + 2;
    const id = str(r.creator_id);
    let bad = false;
    const e = (field: string, code: string, message: string) => { bad = true; err({ code, sheet: 'Creators', row, field, message }); };
    if (!id) e('creator_id', 'MISSING_CREATOR_ID', 'creator_id is required.');
    else if (seenC.has(id)) e('creator_id', 'DUPLICATE_CREATOR_ID', `Duplicate creator_id "${id}" (first seen on row ${seenC.get(id)}).`);
    else seenC.set(id, row);
    if (!str(r.name)) e('name', 'MISSING_NAME', 'name is required.');
    if (!isEmail(str(r.email))) e('email', 'INVALID_CREATOR_EMAIL', `Invalid creator email "${str(r.email)}".`);
    const std = parseMoney(r.standard_fee), max = parseMoney(r.max_fee);
    if (std === null || std <= 0) e('standard_fee', 'INVALID_STANDARD_FEE', `standard_fee must be a positive amount (got "${str(r.standard_fee)}").`);
    if (max === null || max <= 0) e('max_fee', 'INVALID_MAX_FEE', `max_fee must be a positive amount (got "${str(r.max_fee)}").`);
    if (std !== null && max !== null && std > 0 && max > 0 && std > max) e('standard_fee', 'FEE_STRUCTURE', `standard_fee (${str(r.standard_fee)}) exceeds max_fee (${str(r.max_fee)}).`);
    const em = str(r.email).toLowerCase();
    if (isEmail(em)) {
      if (seenEmail.has(em)) warn({ code: 'DUPLICATE_EMAIL', sheet: 'Creators', row, field: 'email', message: `Email ${em} is also used by creator ${seenEmail.get(em)}.` });
      seenEmail.set(em, id);
    }
    if (!bad) creators.push({ creator_external_id: id, name: str(r.name), email: str(r.email), niche: str(r.niche) || null, standard_fee: std!, max_approved_fee: max! });
  });

  // ---- Invitations ----
  const invitations: ValidInvitation[] = [];
  const seenI = new Map<string, number>();
  const creatorIds = new Set(cRows.map((r) => str(r.creator_id)).filter(Boolean));
  const today = new Date(now.toISOString().slice(0, 10));
  iRows.forEach((r, idx) => {
    const row = idx + 2;
    const id = str(r.invite_id);
    let bad = false;
    const e = (field: string, code: string, message: string) => { bad = true; err({ code, sheet: 'Invitations', row, field, message }); };
    if (!id) e('invite_id', 'MISSING_INVITE_ID', 'invite_id is required.');
    else if (seenI.has(id)) e('invite_id', 'DUPLICATE_INVITE_ID', `Duplicate invite_id "${id}" (first seen on row ${seenI.get(id)}).`);
    else seenI.set(id, row);
    const cid = str(r.creator_id);
    if (!cid) e('creator_id', 'MISSING_CREATOR_ID', 'creator_id is required.');
    else if (!creatorIds.has(cid)) e('creator_id', 'UNKNOWN_CREATOR', `Invitation ${id || `row ${row}`} references unknown creator_id "${cid}".`);
    if (!str(r.campaign)) e('campaign', 'MISSING_CAMPAIGN', 'campaign is required.');
    if (!str(r.deliverables)) e('deliverables', 'MISSING_DELIVERABLES', 'deliverables is required.');
    const date = parseDate(r.post_deadline);
    if (!date) e('post_deadline', 'INVALID_DEADLINE', `post_deadline "${str(r.post_deadline)}" is not a valid date.`);
    else if (new Date(date) < today) warn({ code: 'DEADLINE_IN_PAST', sheet: 'Invitations', row, field: 'post_deadline', message: `post_deadline ${date} is in the past.` });
    if (!isEmail(str(r.manager_email))) e('manager_email', 'INVALID_MANAGER_EMAIL', `Invalid manager_email "${str(r.manager_email)}".`);
    if (!bad) invitations.push({
      invite_external_id: id, creator_external_id: cid, campaign: str(r.campaign), product: str(r.product) || null,
      deliverables: str(r.deliverables), posting_deadline: date!, manager_email: str(r.manager_email), position: idx,
    });
  });

  // ---- Soft checks ----
  const invitedCreators = new Set(iRows.map((r) => str(r.creator_id)));
  creators.forEach((c) => { if (!invitedCreators.has(c.creator_external_id)) warn({ code: 'CREATOR_NOT_INVITED', sheet: 'Creators', field: 'creator_id', message: `Creator ${c.creator_external_id} has no invitation and will not be contacted.` }); });
  const camps = new Set(invitations.map((i) => i.campaign));
  if (camps.size > 1) warn({ code: 'MULTIPLE_CAMPAIGNS', sheet: 'Invitations', field: 'campaign', message: `Multiple campaign names found (${[...camps].join(', ')}); the first is used as the batch name.` });
  const mgrs = new Set(invitations.map((i) => i.manager_email.toLowerCase()));
  if (mgrs.size > 1) warn({ code: 'MULTIPLE_MANAGERS', sheet: 'Invitations', field: 'manager_email', message: 'Multiple manager emails found; the summary goes to the first one, escalations to each row\'s own manager.' });
  const known = new Set([...REQ_CREATOR_COLS, ...REQ_INVITE_COLS, 'niche', 'product']);
  const extras = new Set<string>();
  [...cRows, ...iRows].forEach((r) => Object.keys(r).forEach((k) => { if (!known.has(normHeader(k))) extras.add(k); }));
  if (extras.size) warn({ code: 'UNRECOGNISED_COLUMNS', message: `Ignored unrecognised columns: ${[...extras].join(', ')}.` });

  const first = invitations[0];
  return {
    ok: errors.length === 0,
    errors, warnings,
    creators: errors.length ? [] : creators,
    invitations: errors.length ? [] : invitations,
    campaign_name: first?.campaign ?? null,
    product: first ? first.product ?? deriveProduct(first.campaign) : null,
    manager_email: first?.manager_email ?? null,
  };
}
