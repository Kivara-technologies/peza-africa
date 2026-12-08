-- 0025 Revenue Engine foundation: shared CRM, consent, suppression, outreach and agent queue.
-- Additive only. Safe to re-run. Every table is server-only (RLS on, no policies, no anon/authenticated grants).
-- Reuses: profiles (linked identities), automation_runs (run summaries), attribution_* (conversion).
-- Does NOT touch opportunity_sources (jobs product) or seo_* tables.

-- ── Leads ──────────────────────────────────────────────────────────────────
create table if not exists crm_leads (
  id uuid primary key default gen_random_uuid(),
  lead_type text not null check (lead_type in ('seller','buyer','both')),
  lifecycle_status text not null default 'researched'
    check (lifecycle_status in ('researched','qualified','contactable','engaged','registered','activated','transacting','disqualified','suppressed','erased')),
  business_name text, contact_name text, category text, description text,
  country text not null default 'Zambia', province text, district text, town text, website text, notes text,
  dedupe_key text not null unique,
  name_key text, -- hash of business name + district/town; catches name-only rediscovery of a lead first found by phone
  linked_profile_id uuid references profiles(id) on delete set null,
  assigned_agent text check (assigned_agent is null or assigned_agent in ('hunter','ambassador','closer','human')),
  created_by uuid references profiles(id) on delete set null,
  registered_at timestamptz, activated_at timestamptz, first_transaction_at timestamptz, erased_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists crm_leads_status_created_idx on crm_leads(lifecycle_status, created_at desc);
create index if not exists crm_leads_type_status_idx on crm_leads(lead_type, lifecycle_status);
create index if not exists crm_leads_location_idx on crm_leads(country, province, district);
create index if not exists crm_leads_name_key_idx on crm_leads(name_key) where name_key is not null;
create index if not exists crm_leads_profile_idx on crm_leads(linked_profile_id) where linked_profile_id is not null;

create table if not exists lead_sources (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references crm_leads(id) on delete cascade,
  source_type text not null check (source_type in ('public_directory','business_website','social_profile','referral','inbound','manual','marketplace','partner','other')),
  source_name text not null, source_url text,
  collection_basis text not null check (collection_basis in ('public_business_information','user_provided','referral','consented','manual_research','other')),
  terms_note text,
  use_review_status text not null default 'pending' check (use_review_status in ('pending','approved','rejected')),
  reviewed_by uuid references profiles(id) on delete set null, reviewed_at timestamptz,
  collected_at timestamptz not null default now(), created_at timestamptz not null default now()
);
create index if not exists lead_sources_lead_idx on lead_sources(lead_id, collected_at desc);
create index if not exists lead_sources_review_idx on lead_sources(use_review_status, collected_at desc);

create table if not exists channel_identities (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references crm_leads(id) on delete cascade,
  channel text not null check (channel in ('whatsapp','phone','email','facebook','instagram','tiktok','website')),
  value text not null, normalized_value text not null,
  is_primary boolean not null default false,
  verification_status text not null default 'unverified' check (verification_status in ('unverified','verified','invalid')),
  verified_at timestamptz, created_at timestamptz not null default now(),
  unique (channel, normalized_value)
);
create index if not exists channel_identities_lead_idx on channel_identities(lead_id, channel);

-- Commercial quality only. Permission to contact is never part of this score.
create table if not exists lead_scores (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references crm_leads(id) on delete cascade,
  score integer not null check (score between 0 and 100),
  confidence text not null default 'medium' check (confidence in ('low','medium','high')),
  factors jsonb not null default '{}'::jsonb,
  scoring_version text not null, scored_by text not null default 'system',
  scored_at timestamptz not null default now()
);
create index if not exists lead_scores_latest_idx on lead_scores(lead_id, scored_at desc);

-- ── Consent and suppression ────────────────────────────────────────────────
-- Append-only ledger: a withdrawal is a new 'revoked' row, never an update.
-- Holds no contact details, so it survives an erasure request as proof of what was allowed.
create table if not exists consent_records (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references crm_leads(id) on delete restrict,
  identity_id uuid not null references channel_identities(id) on delete restrict,
  channel text not null check (channel in ('whatsapp','phone','email','facebook','instagram','tiktok','website')),
  purpose text not null check (purpose in ('marketing','transactional','service_updates','research')),
  event_status text not null check (event_status in ('granted','revoked')),
  legal_basis text not null default 'consent' check (legal_basis in ('consent','contract','legal_obligation','legitimate_interests','other')),
  evidence_type text not null check (evidence_type in ('web_form','double_opt_in','inbound_keyword','signed_form','recorded_call','api_callback','user_request','admin_record','other')),
  evidence_reference text, wording text,
  captured_at timestamptz not null default now(),
  recorded_by uuid references profiles(id) on delete set null,
  recorded_by_agent text check (recorded_by_agent is null or recorded_by_agent in ('hunter','ambassador','closer','system')),
  created_at timestamptz not null default now()
);
do $$ begin
  alter table consent_records add constraint consent_grant_requires_evidence check (
    event_status <> 'granted' or (
      legal_basis = 'consent' and nullif(trim(evidence_reference), '') is not null
      and evidence_type in ('web_form','double_opt_in','inbound_keyword','signed_form','recorded_call','api_callback')));
exception when duplicate_object then null; end $$;
create index if not exists consent_records_latest_idx on consent_records(identity_id, channel, purpose, captured_at desc, created_at desc);
create index if not exists consent_records_lead_idx on consent_records(lead_id, captured_at desc);

-- Global do-not-contact list keyed by a hash of channel + normalised value, so a STOP holds even if the
-- lead is erased or the same number is rediscovered later. Stores no readable contact details.
create table if not exists contact_suppressions (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('whatsapp','phone','email','facebook','instagram','tiktok','website','all')),
  value_hash text not null,
  reason text not null check (reason in ('opt_out','complaint','erasure','invalid','bounce','admin')),
  source text, created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (channel, value_hash)
);

create table if not exists crm_activities (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references crm_leads(id) on delete cascade,
  actor_type text not null check (actor_type in ('human','agent','system')),
  actor_id uuid references profiles(id) on delete set null,
  actor_agent text check (actor_agent is null or actor_agent in ('hunter','ambassador','closer','orchestrator')),
  activity_type text not null check (activity_type in ('lead_created','source_added','source_reviewed','identity_added','consent_granted','consent_revoked','suppressed','score_recorded','status_changed','note_added','message_sent','message_received','handoff','opportunity_changed','erased')),
  channel text check (channel is null or channel in ('whatsapp','phone','email','facebook','instagram','tiktok','website','internal')),
  summary text not null, metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists crm_activities_lead_idx on crm_activities(lead_id, created_at desc);

create table if not exists sales_opportunities (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references crm_leads(id) on delete cascade,
  kind text not null default 'seller_onboarding' check (kind in ('seller_onboarding','buyer_purchase','bulk_buyer','partnership')),
  title text not null,
  stage text not null default 'new' check (stage in ('new','contacted','interested','qualified','registered','activated','won','lost')),
  estimated_value_ngwee bigint check (estimated_value_ngwee is null or estimated_value_ngwee >= 0),
  owner_agent text check (owner_agent is null or owner_agent in ('ambassador','closer','human')),
  owner_id uuid references profiles(id) on delete set null,
  next_action text, next_action_at timestamptz, outcome_note text,
  won_order_id integer references orders(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists sales_opportunities_stage_idx on sales_opportunities(stage, updated_at desc);
create index if not exists sales_opportunities_lead_idx on sales_opportunities(lead_id, created_at desc);
create index if not exists sales_opportunities_next_idx on sales_opportunities(next_action_at) where stage not in ('won','lost');

-- ── Outreach ───────────────────────────────────────────────────────────────
create table if not exists outreach_campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null, objective text not null check (objective in ('seller_acquisition','buyer_acquisition','reactivation','onboarding_followup')),
  channel text not null check (channel in ('whatsapp','email','facebook','instagram','tiktok')),
  purpose text not null default 'marketing' check (purpose in ('marketing','service_updates')),
  template_ref text not null, template_body text not null,
  audience jsonb not null default '{}'::jsonb,
  daily_cap integer not null default 50 check (daily_cap between 1 and 5000),
  status text not null default 'draft' check (status in ('draft','pending_approval','approved','active','paused','completed','rejected')),
  pause_reason text,
  created_by uuid references profiles(id) on delete set null, created_by_agent text,
  approved_by uuid references profiles(id) on delete set null, approved_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists outreach_campaigns_status_idx on outreach_campaigns(status, created_at desc);

create table if not exists outreach_attempts (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references outreach_campaigns(id) on delete set null,
  lead_id uuid not null references crm_leads(id) on delete cascade,
  identity_id uuid not null references channel_identities(id) on delete cascade,
  consent_record_id uuid references consent_records(id) on delete restrict,
  channel text not null, purpose text not null,
  idempotency_key text not null unique,
  status text not null default 'queued' check (status in ('queued','blocked','sent','delivered','read','replied','failed','opted_out')),
  block_reason text, provider text, provider_message_id text, outbox_id bigint,
  body_preview text,
  created_at timestamptz not null default now(), sent_at timestamptz, updated_at timestamptz not null default now()
);
create index if not exists outreach_attempts_identity_idx on outreach_attempts(identity_id, created_at desc);
create index if not exists outreach_attempts_campaign_idx on outreach_attempts(campaign_id, status, created_at desc);
-- Nothing is ever sent without the consent row it relied on.
do $$ begin
  alter table outreach_attempts add constraint outreach_sent_requires_consent
    check (status in ('queued','blocked','failed') or consent_record_id is not null or purpose <> 'marketing');
exception when duplicate_object then null; end $$;

-- ── Agent queue and audit ──────────────────────────────────────────────────
create table if not exists agent_tasks (
  id uuid primary key default gen_random_uuid(),
  agent text not null check (agent in ('hunter','ambassador','closer','orchestrator')),
  task_type text not null,
  priority integer not null default 100,
  status text not null default 'pending' check (status in ('pending','running','done','failed','dead','cancelled')),
  run_after timestamptz not null default now(),
  attempts integer not null default 0, max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  lease_until timestamptz, locked_by text,
  idempotency_key text not null unique,
  lead_id uuid references crm_leads(id) on delete set null,
  payload jsonb not null default '{}'::jsonb, result jsonb, last_error text,
  created_at timestamptz not null default now(), started_at timestamptz, finished_at timestamptz
);
create index if not exists agent_tasks_claim_idx on agent_tasks(agent, status, priority, run_after);
create index if not exists agent_tasks_lease_idx on agent_tasks(lease_until) where status = 'running';

-- Append-only log of every agent decision and validation outcome.
create table if not exists agent_events (
  id bigserial primary key,
  agent text not null check (agent in ('hunter','ambassador','closer','orchestrator')),
  task_id uuid references agent_tasks(id) on delete set null,
  lead_id uuid references crm_leads(id) on delete set null,
  event_type text not null,
  level text not null default 'info' check (level in ('info','warn','error')),
  model text, prompt_version text,
  validation text check (validation is null or validation in ('passed','rejected','not_applicable')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_events_agent_idx on agent_events(agent, created_at desc);
create index if not exists agent_events_task_idx on agent_events(task_id) where task_id is not null;

-- Agent kill switches and limits, editable by admins without a deploy.
create table if not exists agent_settings (
  agent text primary key check (agent in ('hunter','ambassador','closer','orchestrator')),
  enabled boolean not null default false,
  mode text not null default 'shadow' check (mode in ('shadow','live')),
  daily_budget integer not null default 0 check (daily_budget >= 0),
  config jsonb not null default '{}'::jsonb,
  updated_by uuid references profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into agent_settings (agent, enabled, mode, daily_budget) values
  ('hunter', false, 'shadow', 1000), ('ambassador', false, 'shadow', 0), ('closer', false, 'shadow', 0), ('orchestrator', false, 'shadow', 0)
on conflict (agent) do nothing;

-- ── Append-only guards ─────────────────────────────────────────────────────
create or replace function public.revenue_append_only() returns trigger language plpgsql as $$
begin raise exception '% is append-only; insert a new row instead', tg_table_name; end;
$$;
revoke all on function public.revenue_append_only() from public;
do $$ begin execute 'revoke all on function public.revenue_append_only() from anon, authenticated'; exception when undefined_object then null; end $$;
drop trigger if exists consent_records_append_only on consent_records;
create trigger consent_records_append_only before update or delete on consent_records
  for each row execute function public.revenue_append_only();
drop trigger if exists agent_events_append_only on agent_events;
create trigger agent_events_append_only before update or delete on agent_events
  for each row execute function public.revenue_append_only();

-- ── Lock down ──────────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['crm_leads','lead_sources','channel_identities','lead_scores','consent_records','contact_suppressions',
    'crm_activities','sales_opportunities','outreach_campaigns','outreach_attempts','agent_tasks','agent_events','agent_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public', t);
    begin execute format('revoke all on table public.%I from anon, authenticated', t); exception when undefined_object then null; end;
  end loop;
end $$;
