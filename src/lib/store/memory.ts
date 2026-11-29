import type { CampaignState } from '../types';
import type { Store } from './index';

export class MemoryStore implements Store {
  private campaigns = new Map<string, CampaignState>();
  private keys = new Set<string>();
  private settings = new Map<string, unknown>();

  async getCampaign(id: string) {
    const s = this.campaigns.get(id);
    return s ? structuredClone(s) : null;
  }
  async saveCampaign(state: CampaignState) {
    this.campaigns.set(state.campaign.id, structuredClone(state));
  }
  async listCampaigns() {
    return [...this.campaigns.values()].map((s) => structuredClone(s.campaign)).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async findByRunKey(runKey: string) {
    for (const s of this.campaigns.values()) if (s.campaign.run_key === runKey) return structuredClone(s);
    return null;
  }
  async claimKey(provider: string, eventId: string) {
    const k = `${provider}:${eventId}`;
    if (this.keys.has(k)) return false;
    this.keys.add(k);
    return true;
  }
  async releaseKey(provider: string, eventId: string) {
    this.keys.delete(`${provider}:${eventId}`);
  }
  async getSetting<T>(key: string) {
    return (this.settings.get(key) as T) ?? null;
  }
  async setSetting<T>(key: string, value: T) {
    this.settings.set(key, value);
  }
}
