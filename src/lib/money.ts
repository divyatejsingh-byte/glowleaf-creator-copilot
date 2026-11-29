/** Money helpers. Internal unit = integer minor units (x100). */
export const toMinor = (major: number): number => Math.round(major * 100);

export function parseMoney(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? toMinor(raw) : null;
  const s = String(raw).replace(/(?:inr|rs\.?|rupees?|₹)/gi, '').replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return toMinor(Number(s));
}

/** 1200000 -> "12000", 1250050 -> "12500.50" */
export function formatMajor(minor: number): string {
  const whole = Math.trunc(minor / 100);
  const frac = Math.abs(minor % 100);
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}
