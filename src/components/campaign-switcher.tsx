'use client';

import { ChevronDown, Layers } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface CampaignRow { id: string; campaign_name: string; execution_mode: string; is_simulated: boolean; created_at: string }

/**
 * Top-bar campaign menu. A custom menu (not a native select) so the page keeps exactly one select element.
 * The first entry is "All campaigns"; the rest come from the existing campaign list API, newest first.
 */
export default function CampaignSwitcher({ campaigns, value, onChange }: { campaigns: CampaignRow[]; value: 'all' | string; onChange: (v: 'all' | string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = value === 'all' ? null : campaigns.find((c) => c.id === value);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc); };
  }, [open]);

  const pick = (v: string) => { setOpen(false); onChange(v); };
  const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title="Switch campaign"
        className="inline-flex max-w-[16rem] items-center gap-2 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 hover:border-[#1B4332]">
        <Layers size={14} className="shrink-0 text-[#1B4332]" />
        <span className="truncate">{current ? current.campaign_name : 'All campaigns'}</span>
        <ChevronDown size={14} className="shrink-0 text-stone-500" />
      </button>
      {open && (
        <div role="menu" aria-label="Campaigns" className="absolute left-0 top-full z-20 mt-2 max-h-96 w-80 overflow-y-auto rounded-xl border border-stone-200 bg-white p-1.5 shadow-lg">
          <button role="menuitem" onClick={() => pick('all')} className={`flex w-full flex-col rounded-lg px-3 py-2 text-left hover:bg-stone-50 ${value === 'all' ? 'bg-[#E8F0EA]' : ''}`}>
            <span className="text-sm font-medium">All campaigns</span>
            <span className="text-xs text-stone-500">History and combined numbers</span>
          </button>
          {campaigns.length === 0 && <p className="px-3 py-3 text-xs text-stone-500">No campaigns yet.</p>}
          {campaigns.map((c) => (
            <button key={c.id} role="menuitem" onClick={() => pick(c.id)} className={`flex w-full flex-col rounded-lg px-3 py-2 text-left hover:bg-stone-50 ${value === c.id ? 'bg-[#E8F0EA]' : ''}`}>
              <span className="truncate text-sm font-medium">{c.campaign_name}</span>
              <span className="text-xs text-stone-500">{c.is_simulated ? 'simulated' : 'live'} · {when(c.created_at)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
