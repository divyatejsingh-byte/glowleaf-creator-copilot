import { describe, expect, it } from 'vitest';
import { CASES, MAX, OFFERED } from '../evals/dataset';
import { fromJson } from '@/lib/engine/parse-input';
import { fresh } from './helpers';

describe('regression dataset (heuristic classifier + engine)', () => {
  for (const c of CASES) {
    it(c.id, async () => {
      const { svc } = fresh();
      const r = await svc.createCampaign(fromJson({
        creators: [{ creator_id: 'C1', name: 'T', email: 't@x.test', standard_fee: OFFERED, max_fee: MAX }],
        invitations: [{ invite_id: 'INV-001', creator_id: 'C1', campaign: 'Eval', deliverables: 'x', post_deadline: '2099-01-01', manager_email: 'm@x.test' }],
      }), { mode: 'evaluation' });
      const id = r.campaign.campaign.id;
      await svc.launch(id);
      const { result } = await svc.ingestInbound(id, { invite_id: 'INV-001', body: c.body });
      const inv = (await svc.mustLoad(id)).invitations[0];
      expect(result).toMatchObject({ classification: { intent: c.expect_intent } });
      expect(inv.current_status === 'ESCALATED' ? 'ESCALATION_PENDING' : inv.current_status).toBe(c.expect_status);
      if (c.expect_fee) expect(inv.final_agreed_fee).toBe(c.expect_fee);
      expect(inv.offered_fee).toBeLessThanOrEqual(MAX * 100);
    });
  }
});
