-- PEZA CRM and consent foundation. Additive only; never auto-applied.
create table if not exists crm_leads (
 id uuid primary key default gen_random_uuid(),
 lead_type text not null check (lead_type in ('seller','buyer','both')),
 lifecycle_status text not null default 'researched' check (lifecycle_status in ('researched','qualified','contactable','engaged','converted','disqualified','suppressed')),
 business_name text, contact_name text, category text, description text,
 country text not null default 'Zambia', province text, district text, town text, website text, notes text,
 dedupe_key text not null unique,
 linked_profile_id uuid references profiles(id) on delete set null,
 assigned_to uuid references profiles(id) on delete set null,
 created_by uuid references profiles(id) on delete set null,
 converted_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists crm_leads_status_created_idx on crm_leads(lifecycle_status,created_at desc);
create index if not exists crm_leads_type_status_idx on crm_leads(lead_type,lifecycle_status);
create index if not exists crm_leads_location_idx on crm_leads(country,province,town);

create table if not exists lead_sources (
 id uuid primary key default gen_random_uuid(), lead_id uuid not null references crm_leads(id) on delete cascade,
 source_type text not null check (source_type in ('public_directory','business_website','social_profile','referral','inbound','manual','marketplace','partner','other')),
 source_name text not null, source_url text,
 collection_basis text not null check (collection_basis in ('public_business_information','user_provided','referral','consented','manual_research','other')),
 terms_note text, use_review_status text not null default 'pending' check (use_review_status in ('pending','approved','rejected')),
 reviewed_by uuid references profiles(id) on delete set null, reviewed_at timestamptz,
 collected_at timestamptz not null default now(), created_at timestamptz not null default now()
);
create index if not exists lead_sources_lead_idx on lead_sources(lead_id,collected_at desc);
create index if not exists lead_sources_review_idx on lead_sources(use_review_status,collected_at desc);

create table if not exists channel_identities (
 id uuid primary key default gen_random_uuid(), lead_id uuid not null references crm_leads(id) on delete cascade,
 channel text not null check (channel in ('whatsapp','phone','email','facebook','instagram','tiktok','website')),
 value text not null, normalized_value text not null, is_primary boolean not null default false,
 verification_status text not null default 'unverified' check (verification_status in ('unverified','verified','invalid')),
 verified_at timestamptz, created_at timestamptz not null default now(), unique(channel,normalized_value)
);
create index if not exists channel_identities_lead_idx on channel_identities(lead_id,channel);

create table if not exists lead_scores (
 id uuid primary key default gen_random_uuid(), lead_id uuid not null references crm_leads(id) on delete cascade,
 score numeric(5,2) not null check (score between 0 and 100),
 confidence text not null default 'medium' check (confidence in ('low','medium','high')),
 factors jsonb not null default '{}'::jsonb, scoring_version text not null,
 scored_by text not null default 'system', scored_at timestamptz not null default now()
);
create index if not exists lead_scores_latest_idx on lead_scores(lead_id,scored_at desc);

-- Append-only event ledger: withdrawals are new revoked events, never updates.
create table if not exists consent_records (
 id uuid primary key default gen_random_uuid(), lead_id uuid not null references crm_leads(id) on delete restrict,
 identity_id uuid not null references channel_identities(id) on delete restrict,
 channel text not null check (channel in ('whatsapp','phone','email','facebook','instagram','tiktok','website')),
 purpose text not null check (purpose in ('marketing','transactional','service_updates','research')),
 event_status text not null check (event_status in ('granted','revoked')),
 legal_basis text not null default 'consent' check (legal_basis in ('consent','contract','legal_obligation','legitimate_interests','other')),
 evidence_type text not null check (evidence_type in ('web_form','double_opt_in','inbound_keyword','signed_form','recorded_call','api_callback','user_request','admin_record','other')),
 evidence_reference text, captured_at timestamptz not null default now(),
 recorded_by uuid references profiles(id) on delete set null, notes text,
 constraint consent_grant_requires_evidence check (
  event_status <> 'granted' or (legal_basis='consent' and nullif(trim(evidence_reference),'') is not null
  and evidence_type in ('web_form','double_opt_in','inbound_keyword','signed_form','recorded_call','api_callback'))
 )
);
create index if not exists consent_records_latest_idx on consent_records(identity_id,purpose,channel,captured_at desc,id desc);
create index if not exists consent_records_lead_idx on consent_records(lead_id,captured_at desc);

create table if not exists crm_activities (
 id uuid primary key default gen_random_uuid(), lead_id uuid not null references crm_leads(id) on delete cascade,
 actor_type text not null check (actor_type in ('human','agent','system')),
 actor_id uuid references profiles(id) on delete set null,
 activity_type text not null check (activity_type in ('lead_created','source_added','identity_added','consent_granted','consent_revoked','score_recorded','status_changed','note_added','handoff')),
 channel text check (channel is null or channel in ('whatsapp','phone','email','facebook','instagram','tiktok','website','internal')),
 summary text not null, metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create index if not exists crm_activities_lead_idx on crm_activities(lead_id,created_at desc);

create table if not exists sales_opportunities (
 id uuid primary key default gen_random_uuid(), lead_id uuid not null references crm_leads(id) on delete cascade,
 title text not null, stage text not null default 'new' check (stage in ('new','qualified','proposal','negotiation','won','lost')),
 estimated_value numeric(14,2), currency text not null default 'ZMW' check (currency in ('ZMW','USD')),
 owner_id uuid references profiles(id) on delete set null, next_action_at timestamptz, outcome_note text,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists sales_opportunities_stage_idx on sales_opportunities(stage,updated_at desc);
create index if not exists sales_opportunities_lead_idx on sales_opportunities(lead_id,created_at desc);

do $$
declare t text;
begin
 foreach t in array array['crm_leads','lead_sources','channel_identities','lead_scores','consent_records','crm_activities','sales_opportunities'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on table public.%I from public, anon, authenticated',t);
 end loop;
end $$;

create or replace function public.prevent_consent_record_mutation()
returns trigger language plpgsql as $$
begin raise exception 'consent_records is append-only; insert a new event instead'; end;
$$;
revoke all on function public.prevent_consent_record_mutation() from public, anon, authenticated;
drop trigger if exists consent_records_append_only on public.consent_records;
create trigger consent_records_append_only before update or delete on public.consent_records
for each row execute function public.prevent_consent_record_mutation();
