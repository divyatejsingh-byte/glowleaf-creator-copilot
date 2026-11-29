import { formatMajor } from '../money';
import type { CampaignState, InvitationStatus } from '../types';

/**
 * Machine-readable report format. The evaluator contract is not final, so it is configurable:
 *  - 'legacy' (default, original spec):  "INV-002 | DECLINED |"      / "INV-003 | NO RESPONSE |"
 *  - 'dash'   (latest message):          "INV-002 | DECLINED | -"     / "INV-003 | NO_RESPONSE | -"
 * Select with SUMMARY_FORMAT, per campaign (`summary_format`), or SUMMARY_FORMAT_JSON for a custom profile.
 */
export interface SummaryFormat { name: string; emptyFee: string; labels: Partial<Record<InvitationStatus, string>>; underscoresToSpaces: boolean }

export const SUMMARY_FORMATS: Record<string, SummaryFormat> = {
  // Contract statuses are only CONFIRMED / DECLINED / NO RESPONSE / ESCALATED, so an opt-out is reported as DECLINED.
  // The internal status stays OPT_OUT in the database, dashboard and API; only the emailed/evaluator report maps it.
  legacy: { name: 'legacy', emptyFee: '', labels: { OPT_OUT: 'DECLINED' }, underscoresToSpaces: true },
  dash: { name: 'dash', emptyFee: '-', labels: { OPT_OUT: 'DECLINED' }, underscoresToSpaces: false },
};

export function resolveSummaryFormat(name?: string | null): SummaryFormat {
  const custom = process.env.SUMMARY_FORMAT_JSON;
  if (custom && (!name || name === 'custom')) {
    try {
      const j = JSON.parse(custom) as Partial<SummaryFormat> & { empty_fee?: string; underscores_to_spaces?: boolean };
      return { name: 'custom', emptyFee: j.empty_fee ?? j.emptyFee ?? '', labels: j.labels ?? {}, underscoresToSpaces: j.underscores_to_spaces ?? j.underscoresToSpaces ?? false };
    } catch { /* fall through to named profile */ }
  }
  return SUMMARY_FORMATS[name ?? process.env.SUMMARY_FORMAT ?? 'legacy'] ?? SUMMARY_FORMATS.legacy;
}

export const reportLabel = (s: InvitationStatus, f: SummaryFormat = SUMMARY_FORMATS.legacy) =>
  f.labels[s] ?? (f.underscoresToSpaces ? s.replace(/_/g, ' ') : s);

/** One line per invitation, input order, no fences, no prose. */
export function buildSummaryText(state: CampaignState, format?: string | null): string {
  const f = resolveSummaryFormat(format ?? state.campaign.summary_format);
  return [...state.invitations]
    .sort((a, b) => a.position - b.position)
    .map((i) => {
      const head = `${i.invite_external_id} | ${reportLabel(i.current_status, f)} |`;
      if (i.current_status === 'CONFIRMED' && i.final_agreed_fee !== null) return `${head} ${formatMajor(i.final_agreed_fee)}`;
      return f.emptyFee ? `${head} ${f.emptyFee}` : head;
    })
    .join('\n');
}

export function recount(state: CampaignState) {
  const c = state.campaign;
  const inv = state.invitations;
  c.total_invitations = inv.length;
  c.confirmed_count = inv.filter((i) => i.current_status === 'CONFIRMED').length;
  c.declined_count = inv.filter((i) => i.current_status === 'DECLINED' || i.current_status === 'OPT_OUT').length;
  c.no_response_count = inv.filter((i) => i.current_status === 'NO_RESPONSE').length;
  c.escalated_count = inv.filter((i) => i.current_status === 'ESCALATED' || i.current_status === 'ESCALATION_PENDING').length;
  c.total_confirmed_spend = inv.reduce((s, i) => s + (i.current_status === 'CONFIRMED' ? i.final_agreed_fee ?? 0 : 0), 0);
}
