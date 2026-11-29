import { fromJson } from '@/lib/engine/parse-input';
import { MockClassifier } from '@/lib/ai/classifier';
import { MockEmailAdapter } from '@/lib/adapters/email';
import { CampaignService } from '@/lib/services/campaign-service';
import { MemoryStore } from '@/lib/store/memory';
import { setStore } from '@/lib/store';

export function fresh(email = new MockEmailAdapter()) {
  const store = new MemoryStore();
  setStore(store);
  const svc = new CampaignService({ store, email, classifier: new MockClassifier(), drafter: null });
  return { store, svc, email };
}

export const creators = [
  { creator_id: 'C001', name: 'Asha', email: 'asha@x.test', niche: 'skincare', standard_fee: 10000, max_fee: 12000 },
  { creator_id: 'C002', name: 'Ben', email: 'ben@x.test', niche: 'beauty', standard_fee: 8000, max_fee: 9000 },
];
export const invitations = [
  { invite_id: 'INV-001', creator_id: 'C001', campaign: 'Glow Serum Launch', deliverables: '1 Reel', post_deadline: '2099-01-31', manager_email: 'mgr@glowleaf.test' },
  { invite_id: 'INV-002', creator_id: 'C002', campaign: 'Glow Serum Launch', deliverables: '1 Reel', post_deadline: '2099-01-31', manager_email: 'mgr@glowleaf.test' },
];
export const input = (c = creators, i = invitations) => fromJson({ creators: c, invitations: i });

/** Create + launch a campaign, return its id. */
export async function launched(svc: CampaignService, c = creators, i = invitations) {
  const r = await svc.createCampaign(input(c, i), { mode: 'evaluation', timing: { reminder_after_ms: 1000, no_response_after_reminder_ms: 1000 } });
  if (!r.validation?.ok) throw new Error('validation failed: ' + JSON.stringify(r.validation?.errors));
  const id = r.campaign.campaign.id;
  await svc.launch(id);
  return id;
}
export const st = async (svc: CampaignService, id: string, inv: string) => {
  const s = await svc.mustLoad(id);
  return s.invitations.find((i) => i.invite_external_id === inv)!;
};
