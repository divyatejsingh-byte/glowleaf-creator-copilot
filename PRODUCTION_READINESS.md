# Glowleaf Creator Copilot — Production Readiness Report (Phase 9 audit)

Legend: **VERIFIED** (executed, passing) · **PARTIALLY VERIFIED** · **UNVERIFIED** (not executed) · **FAILED**

Audit environment had **no** Anthropic, Langfuse, Gmail or Supabase credentials. Everything touching those services is UNVERIFIED unless stated. No mock result is presented as a real-integration result.

## 1. Verified
| Item | Status | Evidence |
|---|---|---|
| Evaluation mode never calls Gmail/network; manager notices simulated | VERIFIED | `tests/isolation.test.ts` — GmailAdapter constructor/send/poll and `fetch` are trapped; full run, demo, invalid JSON, invalid .xlsx, `mode=live` refusal all pass |
| Eval uses dedicated mock adapter + isolated in-memory store (own kill switch) | VERIFIED | same file; sim and live stores proven disjoint; Gmail-named adapter on a simulated campaign throws `SAFETY` |
| Invalid workbook → errors, zero creator emails | VERIFIED | isolation + validation tests, HTTP 422, e2e |
| Summary format, order, ids, one-line-per-invite, determinism, no fences/prose | VERIFIED | `tests/summary.test.ts` (all 5 statuses × 2 profiles) |
| All negotiation rules (17 listed scenarios) | VERIFIED | `tests/rules.test.ts` + `negotiation.test.ts`; 50k-case property tests: opt-out overrides everything; CONFIRMED only on explicit acceptance/numeric fee ≤ max; no fee > max; ≤1 max counter; clarification ≤ once |
| AI output cannot bypass the engine (fixtures with wrong/“evil” classifications) | VERIFIED | rules + negotiation tests |
| Escalation policies A and B | VERIFIED | `tests/policy-delivery.test.ts` |
| Uncertain delivery never blindly retried; reconcile found / not-found / no-lookup | VERIFIED (logic, mocked adapter) | same file |
| Migration: tables, FKs, uniques, bigint money, RLS, max-fee trigger, CHECKs, atomic save RPC, cascade, idempotency key uniqueness | VERIFIED on **embedded PostgreSQL 17 (PGlite)** | `tests/db.test.ts` (12 tests) |
| Public routes can’t read live data, launch, resolve, pause live, hit Gmail/cron; rate limit; size/row limits; auth-failure lockout; fail-closed when auth unconfigured | VERIFIED | `tests/security.test.ts` (12 tests) |
| Dashboard critical flows (demo, upload valid/invalid, kill switch, live refused, escalation under policy B) | VERIFIED | Playwright, 6 tests, Chromium, production build |
| TypeScript, ESLint (0 warnings), 136 unit/integration tests, production build | VERIFIED | commands below |

## 2. Compiles but NOT executed
- **Gmail** — OAuth consent/callback, refresh-token use, send, polling, thread/message matching, `findSent` reconciliation, real timeout/5xx classification. **UNVERIFIED.** Needs a dedicated test Gmail account.
- **Claude API** — 12-case regression against the real model (`npm run evals` fails closed without `ANTHROPIC_API_KEY`); real JSON adherence, fee extraction, injection resistance. **UNVERIFIED.** The wrapper (Zod validation, retries, null→escalate, no `max_fee` in prompts) is VERIFIED against a mocked SDK only.
- **Langfuse** — real traces, model/prompt version/tokens/latency visibility. **UNVERIFIED.** Wrapper behaviour (redaction, errors swallowed, negotiation unaffected, no duplicate email) is VERIFIED against a mocked Langfuse only.
- **Supabase** — `SupabaseStore` (supabase-js), PostgREST, `auth.getUser` JWT path, real multi-connection concurrency, real RLS with Supabase roles/JWT claims. **UNVERIFIED** (SQL itself verified on PGlite). “DB unavailable” is verified with simulated store failures: fail-closed before sending.
- **Inngest / Vercel cron** — never run.

## 3. Failures found by the audit, and fixes
| Finding | Severity | Fix |
|---|---|---|
| Evaluation shared the live store (and, with Supabase configured, would have written simulated rows to production) | High | Dedicated in-memory sim store; `storeFor(mode)`; separate kill switches |
| Public `GET /api/campaigns` listed live campaigns | High | Manager-only listing |
| Public `POST /api/kill-switch` could pause live automation when no auth configured; kill-switch GET leaked actor/reason | High | `scope=live` needs manager auth; public sees only `paused` |
| With `MANAGER_API_KEY` set, public evaluator step-wise routes returned 401 | High | Sim campaigns are public; live always strict |
| Gmail “Connect” link could not carry the API-key header | Medium | Connect returns `{url}`; dashboard navigates |
| Timeout/5xx on Gmail send was treated as failure → released key → blind retry/duplicate risk | High | `DeliveryUncertainError`, `UNCERTAIN` state, key kept, reconcile via Gmail Sent before any retry |
| Reply whose response failed to send was marked processed → creator reply lost | High | Reply stays `DEFERRED`, retried on tick |
| Idempotency keys included a counter that changed on retry | Medium | Stable per-kind keys; already-SENT key proceeds without resend |
| Reminder could be sent to a creator whose reply was queued/uncertain | Medium | tick skips those invitations |
| Resume of live kill switch could “send” via a mock adapter | High | Switch only drains simulated campaigns; live drained by the real-adapter cycle |
| No rate/size limits | Medium | Per-IP limits, body/row/reply caps, auth-failure lockout |
| Raw 500s exposed `error.message` | Low | Generic body |
| TypeScript 7 broke `next build`; `@/` alias fragile | Low | TS 6 + webpack alias |

Test-only failures fixed along the way: property-test coverage threshold, mis-scoped Gmail trap in a test, selector strictness in Playwright.

## 4. Remaining security risks
1. Rate limiting is **in-memory per instance** — put an edge limiter (Vercel Firewall/Upstash) in front; spoofable `x-forwarded-for` unless the host overwrites it.
2. Dashboard stores the manager API key in `localStorage` (XSS = key theft). Replace with Supabase sign-in + httpOnly session before real use.
3. Shared static `MANAGER_API_KEY` (no rotation/audit per user). Prefer Supabase JWT + `MANAGER_EMAILS`.
4. Public sandbox is intentionally open; its in-memory store grows with use (no TTL/eviction) — add a cap.
5. Gmail refresh token stored in `app_settings` (service-role only, RLS blocks browsers) but unencrypted at rest.
6. Cron secret compared with `!==` (not constant-time).
7. Send + persist is not one transaction: if the DB write fails *after* an email is sent, keys prevent duplicates but the invitation can stay un-advanced until manually reconciled.
8. Cross-instance concurrency relies on idempotency keys, not row locks.
9. Prompt-injection resistance at the model layer is unverified (the engine layer is verified).

## 5. Business-rule assumptions needing your decision
1. **Report format conflict.** Original spec: `INV-002 | DECLINED |` and `NO RESPONSE`. Your latest message: `INV-002 | DECLINED | -` and `NO_RESPONSE`. Both are implemented (`SUMMARY_FORMAT=legacy|dash|custom`, also per request `summary_format`). **Default remains `legacy`** (decision confirmed by the owner; unchanged behaviour). If the evaluator later turns out to expect the dash format, set `SUMMARY_FORMAT=dash` or send `summary_format: "dash"` per request. `OPT_OUT` is reported as `DECLINED` in the report in both profiles (owner decision, 2026-11-29); the stored status stays `OPT_OUT`.
2. **Escalation policy.** Default **A (`report_as_escalated`)**: unchanged from before, chosen because the spec lists `ESCALATED` as a final state and requires a report when all invitations are final, and an automated evaluator would otherwise never get a report. Trade-off: the manager’s later decision is not reflected in the already-sent report. Switch with `ESCALATION_POLICY=block_until_resolved` or per request.
3. Below-standard counteroffers are accepted at the creator’s lower figure (per spec).
4. A numeric fee ≤ max with `COUNTEROFFER` intent is confirmed without a separate “yes”; an `ACCEPTANCE` naming a different number is treated as a numeric proposal.
5. Opt-out sends no acknowledgement email.
6. Heuristic classifier is the evaluation-mode default; fixtures may supply `classification`.

## 6. Environment variables (names only)
Required for live: `ANTHROPIC_API_KEY`, `CLAUDE_MODEL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `MANAGER_API_KEY` (and/or Supabase auth + `MANAGER_EMAILS`), `CRON_SECRET`, `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`.
Optional: `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `GMAIL_REFRESH_TOKEN`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`, `AI_DRAFTING`, `LLM_COST_IN_PER_MTOK`, `LLM_COST_OUT_PER_MTOK`, `REMINDER_AFTER_MS`, `NO_RESPONSE_AFTER_REMINDER_MS`, `DEFAULT_CURRENCY`, `ESCALATION_POLICY`, `ESCALATION_MARKS_FINAL` (legacy), `SUMMARY_FORMAT`, `SUMMARY_FORMAT_JSON`, `RECONCILE_GRACE_MS`, `RATE_LIMIT_PER_MIN`, `RATE_LIMIT_HEAVY_PER_MIN`, `RATE_LIMIT_AUTHFAIL_PER_MIN`, `MAX_BODY_BYTES`, `MAX_ROWS`, `MAX_REPLIES`.
Evaluation-only deployments need **none** of the above.

## 7. Commands
```
npm run typecheck        # tsc
npm run lint             # eslint (0 warnings)
npm test                 # all 136 vitest tests
npm run test:unit        # rules, summary, validation, negotiation, regression dataset
npm run test:integration # isolation, delivery/escalation policy, observability wrapper
npm run test:security    # API security + abuse controls
npm run test:db          # migration on embedded Postgres (PGlite)
npm run build && npm run test:e2e   # Playwright (needs: npx playwright install chromium)
npm run evals            # REAL Claude regression (needs ANTHROPIC_API_KEY; pushes to Langfuse if keys set)
```

## 8. Deployment blockers
1. Decide the report format (section 5.1).
2. Gmail, Claude/Langfuse and Supabase smoke tests with real credentials (all UNVERIFIED).
3. Replace the localStorage API-key UI with real manager login before exposing live mode.
4. Edge rate limiting; sandbox store cap.
5. Apply migration `0001_init.sql` to a dev Supabase project and run a live-mode dry run with one test creator.
6. Note: migration 0001 was edited in place (new columns, `UNCERTAIN` status) because it had never been applied anywhere; if you applied an earlier copy, rebuild it.

## 9. Go / No-go
- **Public evaluation / demo deployment: GO** — isolated, simulated, rate-limited, fully tested. Confirm the report format first.
- **Live Gmail deployment: NO-GO** until blockers 2–5 are cleared.

---

# Addendum — real-integration verification (2026-11-29)

Run against real services using Gemini (no Anthropic key). Secrets live only in `.env.local` (gitignored).

| Item | Status | Evidence |
|---|---|---|
| Gemini classifier (`gemini-3.8-flash`) — 12-case regression | **VERIFIED** 12/12 | `npm run evals`; prompt-injection case returns low-confidence UNCLEAR (engine escalates: safe) |
| Langfuse tracing (OTLP) | **VERIFIED** | spans with tokens, latency, prompt version, Zod validity, est. cost; PII redacted. Legacy `langfuse` SDK silently sent nothing on Cloud (v3 API removed 2026-11-16) → replaced with OTLP |
| Supabase (dev project `glowleaf-dev`) — migration, RLS, grants, store | **VERIFIED** | `scripts/db-smoke.ts` 13/13: persistence, dedupe, max-fee trigger, CONFIRMED-needs-fee, 25-way key race → 1 winner, atomic rollback, 401 without key |
| Gmail OAuth consent + callback + refresh-token storage | **VERIFIED** | real consent on school Workspace account; token stored in Supabase `app_settings`; refresh→access token OK; scopes `gmail.send`, `gmail.readonly` |
| Gmail send (invitation) | **VERIFIED** | real message + thread in mailbox; id/thread persisted; subject `[SMK-001] …` |
| Inbound polling, thread/sender matching, classification, counteroffer at max_fee | **VERIFIED** | reply "i want 14000" → COUNTEROFFER@95% → one counter at exactly ₹12000; status NEGOTIATING, `max_counter_used=true` |
| Duplicate-message prevention across polls | **VERIFIED** | 2nd poll: outbox 2, inbox 1, no resend |
| Manager auth on live routes | **VERIFIED** | 401 without key on connect/poll/campaign routes |
| Acceptance → confirmation at exact fee → single `Creator outreach summary` report | **VERIFIED on real Gmail** | `SMK-001 \| CONFIRMED \| 12000`; whole negotiation in one Gmail thread |
| Pause / resume (live scope) | **VERIFIED on real Gmail** | reply received while paused was DEFERRED, no email sent; after resume exactly 1 confirmation + 1 report; public status exposes only `paused` |
| Reminder scheduling | **VERIFIED on real Gmail** | one reminder after the interval; a second tick added none |
| Opt-out + suppression | **VERIFIED on real Gmail** | reply classified OPT_OUT@100%, no reply sent, report line `SMK-002 \| OPT OUT \|` (before the 2026-11-29 contract mapping; now `DECLINED`); a later launch to the same address sent 0 emails ("on the global suppression list") |
| Uncertain-delivery reconcile against real Gmail errors, second-counter decline on real Gmail | **UNVERIFIED on real Gmail** | covered by mocked/unit tests only (a real timeout/5xx can't be provoked safely) |

**Bug found by the live run and fixed:** when sender and creator share a mailbox, the app's own sent messages appear in the inbox and could be processed as creator replies. Inbound now ignores any message whose Gmail id matches one we sent (regression test added).

**Notes / risks**
- Gmail app is *Internal* to the school Workspace org; external creators' replies work normally (they only email us), but the OAuth consent itself only works for org accounts. For a personal Gmail sender, use an External app (test mode) instead.
- `/api/health` still reports `classifier: heuristic`; cosmetic (it ignores Gemini).
- Test campaigns (SMK-001 completed, SMK-002 completed/opt-out, SMK-003 unsent) remain in the dev Supabase project; delete when done.
- Lesson from the live run: `scripts/db-smoke.ts` wrote an opt-out for `smoke5@example.test` into the *live* suppression list (it runs in live mode). Suppression list was cleared; the script should clean `suppression` too.

---

# Addendum — authentication removed (2026-11-29)

By owner decision, the manager API key and every `requireManager` check were removed from the backend and dashboard so any visitor or evaluator has immediate access to all features (`MANAGER_API_KEY` / `MANAGER_EMAILS` and the auth-failure lockout no longer exist). Rate limits, size limits, `confirm_live`, the kill switch and evaluation-mode isolation remain; `/api/cron/tick` keeps `CRON_SECRET`.

**Consequence (accepted risk):** on any deployment with Gmail connected, an anonymous visitor can launch live campaigns (sending real email from the connected mailbox to arbitrary addresses), read live campaign data, resolve escalations, and pause or resume live automation. Items 2 and 3 under "Remaining security risks" and the manager-auth lines in the earlier table are superseded by this decision. Mitigations if this is ever undesirable: restore auth, restrict live recipients to an allowlist, or disconnect Gmail from the deployed environment.
