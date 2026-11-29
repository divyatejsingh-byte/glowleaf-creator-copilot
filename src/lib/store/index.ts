import { hasSupabase } from '../config';
import type { CampaignState } from '../types';
import { MemoryStore } from './memory';
import { SupabaseStore } from './supabase';

export interface Store {
  getCampaign(id: string): Promise<CampaignState | null>;
  /** Atomically persists the whole aggregate. */
  saveCampaign(state: CampaignState): Promise<void>;
  listCampaigns(): Promise<CampaignState['campaign'][]>;
  findByRunKey(runKey: string): Promise<CampaignState | null>;
  /** Returns true only for the first caller of (provider, eventId). Backs idempotency + webhook dedupe. */
  claimKey(provider: string, eventId: string): Promise<boolean>;
  releaseKey(provider: string, eventId: string): Promise<void>;
  getSetting<T>(key: string): Promise<T | null>;
  setSetting<T>(key: string, value: T): Promise<void>;
}

const g = globalThis as unknown as { __glowStore?: Store; __glowSimStore?: Store };

/** LIVE store (Supabase when configured). Only live-mode code may use this. */
export function getStore(): Store {
  if (!g.__glowStore) g.__glowStore = hasSupabase() ? new SupabaseStore() : new MemoryStore();
  return g.__glowStore;
}
/**
 * Dedicated, ALWAYS in-memory store for evaluation/demo campaigns. It never touches Supabase, so simulated
 * data cannot read or modify live records (and vice versa), including settings such as the kill switch.
 */
export function getSimStore(): Store {
  if (!g.__glowSimStore) g.__glowSimStore = new MemoryStore();
  return g.__glowSimStore;
}
export const storeFor = (mode: 'evaluation' | 'live' | 'demo'): Store => (mode === 'live' ? getStore() : getSimStore());

/** Test helpers. */
export function setStore(s: Store) { g.__glowStore = s; }
export function setSimStore(s: Store) { g.__glowSimStore = s; }
