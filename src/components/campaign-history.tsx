'use client';

import { rupees } from '@/lib/dashboard-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** "All campaigns" view: recent live and simulated runs, newest first. Click a row to open it. */
export default function CampaignHistory({ views, onOpen }: { views: any[]; onOpen: (id: string) => void }) {
  if (views.length === 0) {
    return <p className="px-6 py-14 text-center text-sm text-stone-500">No campaigns yet. Run the demo or upload a workbook to create one.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
          <tr>{['Campaign', 'Where', 'Created', 'Invitations', 'Confirmed', 'Spend', 'State'].map((h, i) => <th key={h} className={`px-4 py-3 font-medium ${i >= 3 && i <= 5 ? 'text-right' : ''}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {views.map((v) => (
            <tr key={v.campaign_id} onClick={() => onOpen(v.campaign_id)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(v.campaign_id); }} tabIndex={0} aria-label={`Open ${v.campaign_name}`} className="cursor-pointer hover:bg-stone-50/60 focus:bg-stone-50 focus:outline-none">
              <td className="px-4 py-3 font-medium">{v.campaign_name}</td>
              <td className="px-4 py-3 text-stone-600">{v.simulated ? 'simulated' : 'live'} · {v.execution_mode}</td>
              <td className="px-4 py-3 text-stone-600">{new Date(v.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
              <td className="px-4 py-3 text-right tabular-nums">{v.counts.total}</td>
              <td className="px-4 py-3 text-right tabular-nums">{v.counts.confirmed}</td>
              <td className="px-4 py-3 text-right tabular-nums">{rupees(v.total_confirmed_spend)}</td>
              <td className="px-4 py-3"><span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-semibold text-stone-700 ring-1 ring-stone-300/50">{v.status}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
