import ExcelJS from 'exceljs';

export type RawRow = Record<string, unknown>;
export interface RawInput {
  sheets: { creators: RawRow[] | null; invitations: RawRow[] | null };
  sheetNames: string[];
  columnMap?: Record<string, string>;
}

/** Canonical column names plus accepted aliases (after normalisation to snake_case). */
export const COLUMN_ALIASES: Record<string, string> = {
  creator_id: 'creator_id', creatorid: 'creator_id', id: 'creator_id',
  name: 'name', creator_name: 'name', full_name: 'name',
  email: 'email', creator_email: 'email', email_address: 'email',
  niche: 'niche', category: 'niche',
  standard_fee: 'standard_fee', fee: 'standard_fee', base_fee: 'standard_fee',
  max_fee: 'max_fee', maximum_approved_fee: 'max_fee', max_approved_fee: 'max_fee', maximum_fee: 'max_fee', approved_max_fee: 'max_fee',
  invite_id: 'invite_id', invitation_id: 'invite_id', inv_id: 'invite_id',
  campaign: 'campaign', campaign_name: 'campaign',
  product: 'product', product_name: 'product',
  deliverables: 'deliverables', deliverable: 'deliverables',
  post_deadline: 'post_deadline', posting_deadline: 'post_deadline', deadline: 'post_deadline',
  manager_email: 'manager_email', manager: 'manager_email',
};

export const normHeader = (h: unknown): string =>
  String(h ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** Rename keys of a row to canonical names. `custom` maps raw header (any case) -> canonical. */
export function canonicalizeRow(row: RawRow, custom: Record<string, string> = {}): RawRow {
  const customNorm: Record<string, string> = {};
  for (const [k, v] of Object.entries(custom)) customNorm[normHeader(k)] = v;
  const out: RawRow = {};
  for (const [k, v] of Object.entries(row)) {
    const nk = normHeader(k);
    const canon = customNorm[nk] ?? COLUMN_ALIASES[nk] ?? nk;
    if (!(canon in out) || out[canon] === '' || out[canon] == null) out[canon] = v;
  }
  return out;
}

function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if ('text' in o) return o.text; // hyperlink
    if ('result' in o) return o.result; // formula
    if ('richText' in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join('');
  }
  return v;
}

export async function parseWorkbook(buf: ArrayBuffer | Buffer, columnMap?: Record<string, string>): Promise<RawInput> {
  const wb = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await wb.xlsx.load(buf as any);
  const sheetNames = wb.worksheets.map((w) => w.name);
  const find = (target: string) => wb.worksheets.find((w) => normHeader(w.name) === target) ?? null;
  const toRows = (ws: ExcelJS.Worksheet | null): RawRow[] | null => {
    if (!ws) return null;
    const headers: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => (headers[i] = String(cellValue(c.value) ?? '')));
    const rows: RawRow[] = [];
    ws.eachRow((row, rn) => {
      if (rn === 1) return;
      const r: RawRow = {};
      let any = false;
      headers.forEach((h, i) => {
        if (!h) return;
        const v = cellValue(row.getCell(i).value);
        if (v !== null && v !== '') any = true;
        r[h] = v;
      });
      if (any) rows.push(r);
    });
    return rows;
  };
  return { sheets: { creators: toRows(find('creators')), invitations: toRows(find('invitations')) }, sheetNames, columnMap };
}

export function fromJson(body: unknown): RawInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const k of Object.keys(b)) if (keys.includes(normHeader(k))) return b[k];
    return undefined;
  };
  const arr = (v: unknown): RawRow[] | null => (Array.isArray(v) ? (v as RawRow[]) : null);
  return {
    sheets: { creators: arr(pick('creators')), invitations: arr(pick('invitations')) },
    sheetNames: [],
    columnMap: (b.column_map ?? b.columnMap) as Record<string, string> | undefined,
  };
}
