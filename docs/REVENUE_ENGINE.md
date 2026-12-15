# Peza Revenue Engine — foundation (migration 0025)

Three agents share one CRM: **Hunter** finds and scores buyers and sellers, **Ambassador** starts permitted
conversations, **Closer** turns interest into registrations, active listings and delivered orders. This branch is
the foundation they all stand on. No agent sends anything yet.

## What's here

| Piece | File | Rule it enforces |
|---|---|---|
| Schema | `db/migrations/0025_revenue_engine_foundation.sql` | Additive, re-runnable, RLS on, no client access |
| Identity + dedupe | `server/revenue/identity.ts` | One business = one lead (phone ≡ WhatsApp; name + district fingerprint) |
| Scoring | `server/revenue/scoring.ts` | Commercial quality only; consent is never a score input |
| Contact policy | `server/revenue/policy.ts` | Code, not a model, decides who may be contacted |
| CRM service | `server/revenue/crm.ts` | Forward-only lifecycle; registration ≠ sale; append-only consent; STOP + erasure |
| Queue | `server/revenue/queue.ts` | Idempotent enqueue, `SKIP LOCKED` claim, leases, backoff, dead-letter |
| Audit | `server/revenue/audit.ts` | Model output is zod-validated before use; every outcome logged append-only |
| Admin API | `server/routers/crm.ts` (`trpc.crm.*`) | Admin-only; campaigns need admin approval |

## Contact policy (in order; first block wins)

suppressed → invalid identity → lead not contactable → campaign not approved / over daily cap →
(transactional: allowed) → no consent → consent revoked → consent without opt-in evidence →
outside 08:00–20:00 Lusaka → frequency cap (7 days apart, max 3 per 30 days).

A public phone number, email or social profile is **not** consent. Opt-in evidence must be one of: web form,
double opt-in, inbound keyword, signed form, recorded call, API callback — with a reference. The database refuses
a grant without it, and refuses a "sent" marketing attempt that has no consent row.

## Lifecycle (the commercial ladder)

`researched → qualified (score ≥ 55) → contactable (evidenced opt-in) → engaged → registered (linked account)
→ activated (live listing / real enquiry) → transacting (delivered order)`. Terminal: `disqualified`,
`suppressed`, `erased`. Moves are forward-only; `transacting` requires a delivered order for the lead's account.

## Agents start off

`agent_settings` seeds every agent `enabled = false`, `mode = 'shadow'` (Hunter budget 1,000/day).
Shadow mode never contacts anyone. Only an admin can enable an agent or switch it to live.

## Not yet done (next phases)

1. Hunter worker + `/api/cron/agent-tick` driven by pg_cron (bounded batch, < 25 s per tick).
2. Ambassador: STOP handling on the WhatsApp webhook (`isStopMessage` → `suppressIdentity`), send path
   `outreach_attempts` → existing `server/lib/whatsapp.ts` + outbox.
3. Closer: link leads to `profiles`, read real products/orders, add `crm_lead_id` to attribution.
4. Command centre UI (`src/pages/admin/Revenue.tsx`) on top of `crm.overview`.

## Applying

Never auto-applied. Apply to production only with owner approval (gate G3), after the P0 schema-drift baseline.
Never use `drizzle-kit push` against production.
