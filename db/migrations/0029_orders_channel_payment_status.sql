-- These orders columns exist in db/schema.ts and production but were never in a migration,
-- so a fresh database failed on the admin Overview and Orders pages. Safe to re-run.
alter table orders add column if not exists payment_status text not null default 'pending';
alter table orders add column if not exists channel text not null default 'web';
alter table orders add column if not exists wa_phone text;
