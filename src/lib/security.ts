/** Rate limiting + request-size limits for public endpoints. In-memory (per instance); put an edge limiter in front for multi-instance. */
import { HttpError } from './services/campaign-service';

const buckets = new Map<string, number[]>();
const MAX_KEYS = 10_000;

export const limits = () => ({
  perMinute: Number(process.env.RATE_LIMIT_PER_MIN ?? 60),
  heavyPerMinute: Number(process.env.RATE_LIMIT_HEAVY_PER_MIN ?? 20),
  authFailPerMinute: Number(process.env.RATE_LIMIT_AUTHFAIL_PER_MIN ?? 10),
  maxBodyBytes: Number(process.env.MAX_BODY_BYTES ?? 2 * 1024 * 1024),
  maxRows: Number(process.env.MAX_ROWS ?? 1000),
  maxReplies: Number(process.env.MAX_REPLIES ?? 2000),
});

export function clientIp(req: Request): string {
  const xf = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return xf || req.headers.get('x-real-ip') || 'unknown';
}

/** Sliding-window counter. Throws 429 when exceeded. */
export function rateLimit(key: string, max: number, windowMs = 60_000, now = Date.now()) {
  if (buckets.size > MAX_KEYS) buckets.clear();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    buckets.set(key, hits);
    throw new HttpError(429, 'Rate limit exceeded; slow down');
  }
  hits.push(now);
  buckets.set(key, hits);
}

export const noteAuthFailure = (req: Request) => {
  try { rateLimit(`authfail:${clientIp(req)}`, limits().authFailPerMinute); } catch { /* the next request will be refused */ }
};

export function guard(req: Request, opts: { heavy?: boolean } = {}) {
  const ip = clientIp(req);
  const l = limits();
  // Refuse clients that have been failing auth.
  if ((buckets.get(`authfail:${ip}`) ?? []).filter((t) => Date.now() - t < 60_000).length >= l.authFailPerMinute) {
    throw new HttpError(429, 'Too many failed authentication attempts');
  }
  rateLimit(`${opts.heavy ? 'heavy' : 'all'}:${ip}`, opts.heavy ? l.heavyPerMinute : l.perMinute);
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > l.maxBodyBytes) throw new HttpError(413, `Request body too large (max ${l.maxBodyBytes} bytes)`);
}

export const resetRateLimits = () => buckets.clear();
