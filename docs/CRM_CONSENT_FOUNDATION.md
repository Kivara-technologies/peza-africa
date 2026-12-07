# CRM and consent foundation

## Scope
Adds CRM leads, source provenance, normalized channel identities, lead-score history, append-only consent events, CRM activities and a lightweight sales-opportunity pipeline. This phase does not implement scraping, outreach dispatch, campaigns, AI agents or a dashboard.

## Security
All tables have RLS enabled, no client policies and privileges revoked from \`PUBLIC\`, \`anon\` and \`authenticated\`. The intended access path is trusted server-side code through admin-protected tRPC procedures.

Consent is an append-only event ledger. A withdrawal is a new \`revoked\` event. Marketing eligibility is fail-closed and requires the latest event for the exact identity, channel and purpose to be an explicit consent grant with a durable evidence reference. Public contact information is not consent.

## API
The admin-only \`crm\` router supports lead creation/listing, source review, status changes, consent event recording and checking, lead scoring, activity logging and opportunity creation. It cannot send messages or launch campaigns.

## Migration
\`db/migrations/0022_crm_consent_foundation.sql\` is additive and has not been applied to any database. Production application requires separate explicit approval.
