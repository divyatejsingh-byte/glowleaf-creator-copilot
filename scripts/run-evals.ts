/**
 * Runs the regression dataset against the REAL LLM classifier (needs GEMINI_API_KEY in .env.local; Claude only if
 * LLM_PROVIDER=claude). Every call is traced to Langfuse over OTLP when Langfuse keys are set. Usage: npm run evals
 */
import { makeLlmClassifier } from '../src/lib/ai/classifier';
import { flushLangfuse, langfuseRest } from '../src/lib/observability/langfuse';
import { CASES, OFFERED } from '../evals/dataset';

async function main() {
  const clf = makeLlmClassifier();
  if (!clf) throw new Error('Set GEMINI_API_KEY in .env.local');
  const rest = langfuseRest();
  if (rest) {
    // Best effort: Langfuse Cloud may have retired parts of its REST API; failures here never affect the run.
    const name = 'glowleaf-reply-classifier-regression';
    const d = await rest('/api/public/v2/datasets', { method: 'POST', body: JSON.stringify({ name, description: 'Creator reply classification regression set' }) }).catch(() => null);
    console.log(`dataset create: HTTP ${d?.status ?? 'unreachable'}`);
    for (const c of CASES) {
      await rest('/api/public/dataset-items', { method: 'POST', body: JSON.stringify({ datasetName: name, id: c.id, input: { body: c.body, offered_fee: OFFERED }, expectedOutput: { intent: c.expect_intent } }) }).catch(() => null);
    }
  }
  let pass = 0;
  for (const c of CASES) {
    const out = await clf.classify({ subject: 'Re: [INV-001]', body: c.body, offered_fee_major: OFFERED, currency: 'INR', clarification_used: false }, { campaignId: 'eval', invitationId: c.id });
    const ok = out?.intent === c.expect_intent || (!!out && !!c.also_ok_intents?.includes(out.intent));
    if (ok) pass++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${c.id}: got ${out?.intent ?? 'null'} (${out?.confidence ?? '-'}) expected ${c.expect_intent}`);
  }
  console.log(`${pass}/${CASES.length} passed`);
  await flushLangfuse();
}
main().catch((e) => { console.error(e); process.exit(1); });
