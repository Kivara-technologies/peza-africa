# CRM foundation: validation and activation runbook

## Current release boundary
The CRM is implemented on `feat/crm-consent-foundation`. It is not deployed and its migration is not applied to production. Keep the branch isolated until CI and database validation pass. Do not merge or deploy as part of this runbook.

## Included
- Admin-only CRM API and admin console at `/admin/crm`
- Buyer/seller prospect register, search, type filter and lead creation
- Source provenance captured at lead creation
- Channel identity, lead score history, sales activities and opportunities API
- Append-only consent events and fail-closed marketing eligibility check
- GitHub Actions workflow for install, type-check, unit tests, lint and production build

## Validation sequence
1. Confirm the GitHub Actions workflow completes successfully on this branch.
2. Review the full diff and dependency lockfile consistency.
3. Create an isolated Supabase development branch or disposable PostgreSQL database.
4. Apply only `db/migrations/0022_crm_consent_foundation.sql` there.
5. Verify all seven tables, constraints, indexes, RLS enablement, table grants and the consent immutability trigger.
6. Run the application against that isolated database with a test admin account.
7. Test lead create/list/detail, source review, score recording, opportunity creation, consent grant, consent withdrawal and marketing eligibility.
8. Verify a non-admin cannot call any CRM endpoint and authenticated/anonymous browser clients cannot read or mutate CRM tables directly.
9. Record the test results and security review before requesting production approval.

## Consent acceptance tests
- No consent event: ineligible.
- Publicly listed phone/email/social profile: ineligible.
- Grant without accepted affirmative evidence: rejected by API and database constraint.
- Valid grant: eligible only for that identity, channel and marketing purpose.
- Later revocation: ineligible.
- Consent for another channel, identity or purpose: does not grant eligibility.
- Consent history cannot be updated or deleted; withdrawal is a new event.

## Important limitations
- The CRM page is a lead register and creation workflow, not a bulk prospecting interface.
- The API supports consent and opportunity operations, but the dashboard does not yet expose all record-detail workflows.
- No Hunter, Ambassador or Closer agents, scraping, campaign scheduler, outbound dispatcher or WhatsApp sending are enabled.
- Source approval is not marketing consent.
- No guarantee is made that a target of 1,000 researched prospects per day is achievable or that all records are contactable.

## Production activation gate
Production migration, deployment, live outreach, provider changes and credential changes require separate explicit approval. Before production activation, confirm applicable Zambia data-protection and electronic-communications requirements, retention/deletion rules, opt-out handling, operator access and incident response.
