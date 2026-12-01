'use client';

import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { countByFilter, creatorSummary, filterInvites, FILTERS, moveSelection, rupees, type FilterKey } from '@/lib/dashboard-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
const label = (s: string) => s.replace(/_/g, ' ');

interface Props {
  invs: any[];
  selected: string | null;
  statusClass: (status: string) => string;
  onSelect: (id: string) => void;
  onResolve: (id: string, decision: string) => void;
  /** Arrow-key navigation is only live while this table is the visible tab. */
  keyboard: boolean;
}

/** Creator table with status chips, search, a plain-English summary per row and up/down keyboard navigation. */
export default function CreatorTable({ invs, selected, statusClass, onSelect, onResolve, keyboard }: Props) {
  const [filter, setFilter] = useState<FilterKey>('all');
  const [query, setQuery] = useState('');
  const rows = useMemo(() => filterInvites(invs, filter, query), [invs, filter, query]);
  const counts = useMemo(() => countByFilter(invs), [invs]);
  const ids = useMemo(() => rows.map((r) => r.invite_id), [rows]);

  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const next = moveSelection(ids, selected, e.key === 'ArrowDown' ? 1 : -1);
      if (!next) return;
      e.preventDefault();
      onSelect(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keyboard, ids, selected, onSelect]);

  useEffect(() => {
    if (selected) document.querySelector(`[data-invite="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button key={f.key} onClick={() => setFilter(f.key)} aria-pressed={filter === f.key}
              className={`rounded-full px-3 py-1 text-xs font-medium ring-1 transition ${filter === f.key ? 'bg-[#1B4332] text-white ring-[#1B4332]' : 'bg-white text-stone-700 ring-stone-300 hover:bg-stone-50'}`}>
              {f.label} <span className="tabular-nums opacity-70">{counts[f.key]}</span>
            </button>
          ))}
        </div>
        <label className="relative">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search creators" aria-label="Search creators"
            className="w-56 rounded-lg border border-stone-300 bg-white py-1.5 pl-8 pr-3 text-sm focus:border-[#1B4332] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20" />
        </label>
      </div>

      <div className="overflow-x-auto rounded-xl border border-stone-200/80">
        <table className="w-full text-left text-sm">
          <thead className="bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
            <tr>{['Invite', 'Creator', 'Status', 'Standard', 'Max', 'Agreed', ''].map((h, i) => <th key={h + i} className={`px-4 py-3 font-medium ${i >= 3 && i <= 5 ? 'text-right' : ''}`}>{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {rows.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-stone-500">No creators match this filter.</td></tr>}
            {rows.map((i) => (
              <tr key={i.invite_id} data-invite={i.invite_id} onClick={() => onSelect(i.invite_id)} onKeyDown={(e) => { if (e.key === 'Enter') onSelect(i.invite_id); }}
                tabIndex={0} aria-label={`Inspect ${i.creator_name}`} aria-selected={selected === i.invite_id}
                className={`cursor-pointer focus:outline-none ${selected === i.invite_id ? 'bg-[#E8F0EA]/60' : 'hover:bg-stone-50/60 focus:bg-stone-50'}`}>
                <td className="px-4 py-3 align-top font-mono text-xs text-stone-600">{i.invite_id}</td>
                <td className="px-4 py-3">
                  <div className="font-medium">{i.creator_name}</div>
                  <div className="mt-0.5 text-xs text-stone-500">{creatorSummary(i)}</div>
                </td>
                <td className="px-4 py-3 align-top"><span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${statusClass(i.status)}`}>{label(i.status)}</span></td>
                <td className="px-4 py-3 text-right align-top tabular-nums text-stone-600">{rupees(i.standard_fee)}</td>
                <td className="px-4 py-3 text-right align-top tabular-nums text-stone-600">{rupees(i.max_fee)}</td>
                <td className={`px-4 py-3 text-right align-top tabular-nums ${i.final_agreed_fee ? 'font-semibold text-emerald-900' : 'text-stone-400'}`}>{rupees(i.final_agreed_fee)}</td>
                <td className="space-x-1.5 whitespace-nowrap px-4 py-3 text-right align-top">
                  {i.status === 'ESCALATION_PENDING' && (
                    <>
                      <button onClick={(e) => { e.stopPropagation(); onResolve(i.invite_id, 'APPROVE'); }} className="rounded-lg bg-[#1B4332] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#14352a]">APPROVE</button>
                      <button onClick={(e) => { e.stopPropagation(); onResolve(i.invite_id, 'REJECT'); }} className="rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50">REJECT</button>
                      <button onClick={(e) => { e.stopPropagation(); onResolve(i.invite_id, 'HANDLE_MANUALLY'); }} className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50">HANDLE_MANUALLY</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-stone-400">Tip: press the up or down arrow to open the inspector and move between creators.</p>
    </div>
  );
}
