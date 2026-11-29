import { json } from '@/lib/api';
import { llmProvider } from '@/lib/ai/classifier';
import { hasGmail, hasSupabase } from '@/lib/config';

export const runtime = 'nodejs';

export async function GET() {
  return json({
    ok: true,
    store: hasSupabase() ? 'supabase' : 'memory',
    classifier: `${llmProvider() ?? 'none'} (live mode) / heuristic (evaluation, demo)`,
    gmail_configured: hasGmail(),
    langfuse_configured: !!(process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY),
  });
}
