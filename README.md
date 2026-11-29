# Glowleaf Creator Copilot

Autonomous creator outreach + negotiation. **AI understands text; deterministic code decides; Supabase stores; Langfuse observes; Gmail delivers.**

```
npm i && npm run dev        # works with zero config (in-memory store, heuristic classifier, mock email)
npm test                    # 41 tests: validation, negotiation rules, kill switch, regression dataset
npm run build
```

## Modes
| Mode | Email | Classifier | Notes |
|---|---|---|---|
| `evaluation` | mock (never sent) | heuristic, or per-reply `classification` fixture | public, no login, idempotent via `run_key` |
| `demo` | mock | heuristic | `POST /api/demo` — 14 fictional creators, every branch |
| `live` | Gmail API | Claude (+ Langfuse) | no login: open to any visitor; launch needs an explicit `confirm_live:true` |

All three run the **same** `CampaignService` + `negotiation.ts`; only adapters differ.

## Evaluation API
`POST /api/evaluate` — JSON `{creators[], invitations[], replies?[], run_key?, reminder_after_ms?, no_response_after_reminder_ms?, simulate_time?, column_map?}` or multipart (`file`=.xlsx, optional `replies` JSON string).
- `replies[]`: `{invite_id, body, classification?, from?, message_id?, phase?: "initial"|"after_reminder"}`. Replies are applied in order; then a virtual clock fires the reminder, the `after_reminder` replies, and the no-response window. Set `simulate_time:false` to skip timers.
- Success → `200` with `status`, `invitations[]` (fees in major units), `outbox[]` (every email incl. `[INV-XXX]` subjects, `ESCALATION [INV-XXX]`), `summary_email`, `summary_text`, `events`, `audit`.
- Validation failure → `422` `{status:"VALIDATION_FAILED", errors[], warnings[], emails_sent_to_creators:0}`; nothing is sent to creators.
- Step-wise: `POST /api/campaigns` (+`launch:true`), `POST /api/campaigns/:id/replies`, `/tick {advance_ms}`, `/escalations {invite_id, decision: APPROVE|REJECT|HANDLE_MANUALLY|RESUME}`, `/pause`, `GET /api/campaigns/:id`. `POST/GET /api/kill-switch {paused, reason}`.
  (Step-wise flows need a shared store: set Supabase env vars on serverless hosts; the in-memory store is per-instance.)

## Architecture
- `src/lib/engine/` — `validation` (whole-file, all errors at once), `negotiation` (pure decision function), `kill-engine` (send gate, fee guards, opt-out keyword net; imports nothing from AI), `state-machine` (centralised transitions), `summary`.
- `src/lib/ai/` — Zod-validated classifier (`ClaudeClassifier`, 2 retries; invalid ⇒ escalate), heuristic `mock-classifier`, optional drafter (fee-guarded; templates are the default). Claude never sees `max_fee`.
- `src/lib/services/campaign-service.ts` — orchestration, idempotent sends (`claimKey`), per-campaign lock, deferral while paused.
- `src/lib/observability/langfuse.ts` — traces/generations with prompt version, tokens, latency, Zod validity, retries, est. cost; PII redacted; every call try/caught. Dataset: `evals/dataset.ts`; `npm run evals` runs it against real Claude and pushes scores.
- `supabase/migrations/0001_init.sql` — schema, RLS (anon gets nothing), DB-level max-fee trigger, atomic `save_campaign_state()` RPC.
- Background: Inngest cron (`/api/inngest`, every 5 min) and a Vercel-cron fallback (`/api/cron/tick` with `CRON_SECRET`) run reminders, no-response closure and Gmail polling.

## Decisions / assumptions to review
1. **ESCALATED**: an escalation stays `ESCALATION_PENDING` (manager can resolve it). Once every *other* invitation is final, pending escalations are promoted to `ESCALATED` so the single summary can go out (`ESCALATION_MARKS_FINAL=false` disables this and holds the report until the manager resolves).
2. In the emailed report / evaluator `summary_text`, an `OPT_OUT` invitation is reported as `DECLINED` (the contract has only CONFIRMED, DECLINED, NO RESPONSE, ESCALATED). The internal status stays `OPT_OUT` in the database, API (`invitations[].status`) and dashboard.
3. Fees are integer minor units internally; the report prints whole numbers (`12000`) and decimals only when needed.
4. `creators` rows carry `campaign_id` (not global) so simulated and live data never mix and per-campaign fees can differ.
5. Confidence: UNCLEAR replies follow rule 6.6 (clarify once, then decline) even in the 70–89 band; other intents in 70–89 clarify once then escalate; <70 escalates.

## Not done / not verified
- Live Gmail OAuth/send/poll, Claude calls, Langfuse, Inngest, and the Supabase migration/store were **not run** (no credentials here) — they are written against the documented APIs and typecheck, but need a smoke test with real keys.
- No Playwright e2e; shadcn/ui and Recharts were not added (plain Tailwind UI). Manager login UI is an API-key field, not a Supabase sign-in page.
- Manager replies by email to `ESCALATION [INV-XXX]` are not parsed; resolve via dashboard/API.
- Concurrency lock is per process; cross-instance safety relies on DB idempotency keys, not row-level locking.

## Access model (no authentication)
All endpoints and the dashboard are open: there is no manager key or login. Remaining safeguards: per-IP rate limits, request/row size caps, the explicit `confirm_live` step before any real email is sent, the pause switch, and simulation-only isolation for `/api/evaluate`. `/api/cron/tick` keeps its own `CRON_SECRET` (it is for Vercel Cron, not users).
**Anyone who can reach a deployment that has Gmail connected can send email from that mailbox.** Only deploy live mode publicly if that is acceptable.
