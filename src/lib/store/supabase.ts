import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { CampaignState } from '../types';
import type { Store } from './index';

/**
 * Supabase-backed store (server-side, service-role key). The aggregate is persisted by the
 * `save_campaign_state` Postgres function so every status/fee transition lands in ONE transaction.
 */
export class SupabaseStore implements Store {
  private db: SupabaseClient;
  constructor() {
    this.db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  }

  private async rows<T>(table: string, campaignId: string): Promise<T[]> {
    const { data, error } = await this.db.from(table).select('*').eq('campaign_id', campaignId);
    if (error) throw new Error(`${table}: ${error.message}`);
    return (data ?? []) as T[];
  }

  async getCampaign(id: string): Promise<CampaignState | null> {
    const { data, error } = await this.db.from('campaigns').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(`campaigns: ${error.message}`);
    if (!data) return null;
    const [creators, invitations, messages, events, escalations, audit] = await Promise.all([
      this.rows('creators', id), this.rows('invitations', id), this.rows('email_messages', id),
      this.rows('negotiation_events', id), this.rows('escalations', id), this.rows('audit_logs', id),
    ]);
    return { campaign: data, creators, invitations, messages, events, escalations, audit } as unknown as CampaignState;
  }

  async saveCampaign(state: CampaignState) {
    const { error } = await this.db.rpc('save_campaign_state', { payload: state });
    if (error) throw new Error(`save_campaign_state: ${error.message}`);
  }

  async listCampaigns() {
    const { data, error } = await this.db.from('campaigns').select('*').order('created_at', { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    return (data ?? []) as CampaignState['campaign'][];
  }

  async findByRunKey(runKey: string) {
    const { data } = await this.db.from('campaigns').select('id').eq('run_key', runKey).maybeSingle();
    return data ? this.getCampaign(data.id as string) : null;
  }

  async claimKey(provider: string, eventId: string) {
    const { error } = await this.db.from('processed_webhook_events').insert({ provider, event_id: eventId, processing_status: 'CLAIMED' });
    if (!error) return true;
    if (error.code === '23505') return false; // unique violation => already claimed
    throw new Error(`claimKey: ${error.message}`);
  }

  async releaseKey(provider: string, eventId: string) {
    await this.db.from('processed_webhook_events').delete().eq('provider', provider).eq('event_id', eventId);
  }

  async getSetting<T>(key: string) {
    const { data } = await this.db.from('app_settings').select('value').eq('key', key).maybeSingle();
    return (data?.value as T) ?? null;
  }

  async setSetting<T>(key: string, value: T) {
    const { error } = await this.db.from('app_settings').upsert({ key, value, updated_at: new Date().toISOString() });
    if (error) throw new Error(`setSetting: ${error.message}`);
  }
}
