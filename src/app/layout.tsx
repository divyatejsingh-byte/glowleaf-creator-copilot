import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = { title: 'Glowleaf Creator Copilot', description: 'Autonomous creator outreach and negotiation' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#FAF9F6] text-[#1C1917] antialiased">{children}</body>
    </html>
  );
}
