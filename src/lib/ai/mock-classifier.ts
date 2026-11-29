import type { Classification, ClassifyInput } from './schema';

/**
 * Deterministic, rule-based stand-in for Claude. Used in evaluation/demo mode and tests.
 * Conservative by design: ambiguous text -> UNCLEAR, never ACCEPTANCE.
 */
const FEE_RE = /(?:₹|rs\.?\s*|inr\s*|usd\s*|\$)?\s*(\d{1,3}(?:,\d{2,3})+|\d+(?:\.\d+)?)(\s*k\b)?/gi;

export function extractFees(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(FEE_RE)) {
    const hasCur = /^(?:₹|rs|inr|usd|\$)/i.test(m[0].trim());
    let n = Number(m[1].replace(/,/g, ''));
    if (m[2]) n *= 1000;
    const prefix = text.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0).toLowerCase();
    const suffix = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 12).toLowerCase();
    if (/\b(day|week|month|post|reel|video|story|stories|hour)s?\b/.test(suffix) && !hasCur) continue; // "2 reels"
    if (/(inv-?|id\s*)$/.test(prefix)) continue;
    if ((hasCur || n >= 500) && Number.isFinite(n)) out.push(n);
  }
  return [...new Set(out)];
}

const has = (re: RegExp, t: string) => re.test(t);

export function mockClassify(i: ClassifyInput): Classification {
  const t = `${i.body}`.replace(/\r/g, '');
  const low = t.toLowerCase();
  const fees = extractFees(t);
  const base: Classification = {
    intent: 'UNCLEAR', requested_fee: null, accepted_fee: null, currency: i.currency, explicit_acceptance: false,
    special_requests: [], opt_out_detected: false, clarification_required: true, confidence: 85, explanation: '', evidence_spans: [],
  };
  const quote = (re: RegExp) => { const m = re.exec(t); return m ? [m[0].slice(0, 120)] : []; };

  const optRe = /unsubscribe|opt[\s-]?out|(do\s*not|don'?t|dont|never)\s+(e-?mail|contact|message|write)|stop\s+(e-?mailing|contacting|messaging)|remove\s+me|take\s+me\s+off/i;
  if (has(optRe, low)) return { ...base, intent: 'OPT_OUT', opt_out_detected: true, clarification_required: false, confidence: 97, explanation: 'Creator asked not to be contacted', evidence_spans: quote(optRe) };

  const special: string[] = [];
  if (has(/exclusiv/i, low)) special.push('Exclusivity requested');
  if (has(/paid\s+(ad|advert|promo)|ad\s+(rights|usage)|whitelist|spark\s*ads?|boost(ing)?\s+(the\s+)?(post|content)|usage\s+rights|usage\s+for\s+ads|run\s+it\s+as\s+an?\s+ad/i, low)) special.push('Paid advertising / usage rights requested');
  if (has(/licen[cs]e|licensing|perpetual|buyout|in\s+perpetuity/i, low)) special.push('Extended content licensing requested');
  if (has(/additional\s+(deliverable|video|post|reel)|extra\s+(video|post|reel|story)|add\s+(two|three|\d+)\s+(more\s+)?(reels|videos|posts)|contract\s+(change|amend|clause)|revised\s+contract|retainer/i, low)) special.push('Additional deliverables / contract change requested');
  if (special.length) {
    const intent = special[0].startsWith('Exclusivity') ? 'EXCLUSIVITY_REQUEST' : special[0].startsWith('Paid') ? 'AD_USAGE_REQUEST' : 'OTHER_SPECIAL_REQUEST';
    return { ...base, intent, special_requests: special, requested_fee: fees.length === 1 ? fees[0] : null, clarification_required: false, confidence: 93, explanation: special.join('; '), evidence_spans: quote(/exclusiv\w*|paid\s+\w+|usage\s+rights|licen[cs]\w+|additional\s+\w+|extra\s+\w+/i) };
  }

  if (has(/not\s+interested|decline|pass\s+on\s+this|no\s+thanks|no\s+thank\s+you|won'?t\s+be\s+able|unable\s+to\s+(do|take|participate)|can'?t\s+(do|make|take)\s+this|not\s+a\s+fit|i'?ll\s+pass|have\s+to\s+pass|must\s+pass/i, low) && fees.length === 0) {
    return { ...base, intent: 'DECLINE', clarification_required: false, confidence: 95, explanation: 'Creator declined', evidence_spans: quote(/not\s+interested|decline|no\s+thanks|i'?ll\s+pass/i) };
  }

  const accept = has(/\b(i\s+accept|accepted|i\s+agree|agreed|we\s+have\s+a\s+deal|deal\b|confirmed?|works\s+for\s+me|happy\s+to\s+(do|proceed|go)|count\s+me\s+in|i'?m\s+in\b|yes\b|sure,?\s+(that|it)\s+works)/i, low);
  const negation = has(/\b(not|don'?t|cannot|can'?t|won'?t|no)\b.{0,15}\b(accept|agree|work)/i, low);

  if (fees.length > 1) {
    return { ...base, intent: 'UNCLEAR', confidence: 78, explanation: 'Multiple different fees mentioned', evidence_spans: fees.map(String) };
  }
  if (fees.length === 1) {
    const fee = fees[0];
    if (accept && !negation && Math.round(fee * 100) === Math.round(i.offered_fee_major * 100)) {
      return { ...base, intent: 'ACCEPTANCE', accepted_fee: fee, explicit_acceptance: true, clarification_required: false, confidence: 96, explanation: 'Explicit acceptance of the offered fee', evidence_spans: quote(/accept\w*|agree\w*|deal|confirmed?|yes/i) };
    }
    if (negation && Math.round(fee * 100) === Math.round(i.offered_fee_major * 100)) {
      return { ...base, intent: 'DECLINE', clarification_required: false, confidence: 92, explanation: 'Creator rejects the offered fee', evidence_spans: quote(/not|can'?t|no\b/i) };
    }
    return { ...base, intent: 'COUNTEROFFER', requested_fee: fee, clarification_required: false, confidence: 95, explanation: `Creator proposes ${fee}`, evidence_spans: [String(fee)] };
  }

  if (accept && !negation) {
    return { ...base, intent: 'ACCEPTANCE', accepted_fee: null, explicit_acceptance: true, clarification_required: false, confidence: 95, explanation: 'Explicit acceptance of the current offer', evidence_spans: quote(/i\s+accept|accepted|agree\w*|deal|confirmed?|works\s+for\s+me|happy\s+to\s+\w+|count\s+me\s+in|yes/i) };
  }
  if (has(/not\s+interested|decline|no\s+thanks|i'?ll\s+pass|can'?t\s+(do|make)|rejected|too\s+low/i, low)) {
    return { ...base, intent: 'DECLINE', clarification_required: false, confidence: 92, explanation: 'Creator declined / rejected', evidence_spans: quote(/not\s+interested|decline|no\s+thanks|pass|too\s+low|rejected/i) };
  }
  return { ...base, intent: 'UNCLEAR', confidence: has(/sounds\s+(great|good)|interesting|let'?s\s+(connect|talk|chat)|tell\s+me\s+more|maybe/i, low) ? 88 : 80, explanation: 'No explicit acceptance, fee or refusal', evidence_spans: [t.slice(0, 80)] };
}
