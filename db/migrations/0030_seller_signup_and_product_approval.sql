-- Seller self-signup, product approval and trusted sellers.
--
-- ADDITIVE and backward compatible: every existing product is marked 'approved' so nothing
-- disappears from the shop, and the code that is live today ignores the new columns.
--
-- Rules enforced here, in the database (not only in the page):
--   * A vendor's product starts 'pending'. Only a moderator (the admin console) can approve it.
--   * A 'trusted' seller (3 products approved by an admin, never revoked) gets new products
--     published automatically, and they are listed as auto_published for review.
--   * A vendor can never switch a product to 'approved', re-enable one an admin hid,
--     feature it, or set ratings, whatever route the write takes (PostgREST or the server).
--   * Public reads see only approved, active, un-hidden products of approved sellers.
--
-- "Moderator" = the transaction set peza.moderator = 'on' (select set_config('peza.moderator','on',true)).
-- Only trusted server code can do that; PostgREST clients cannot set a custom setting.
-- Safe to re-run.

-- ── Seller profile fields ───────────────────────────────────────────────────
alter table profiles
  add column if not exists seller_area text,
  add column if not exists signup_method text,
  add column if not exists trusted_seller boolean not null default false,
  add column if not exists trusted_at timestamptz,
  add column if not exists trust_revoked_at timestamptz,
  add column if not exists pilot_cohort text,
  add column if not exists pilot_started_at timestamptz,
  add column if not exists pilot_ends_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_signup_method_check') then
    alter table profiles add constraint profiles_signup_method_check
      check (signup_method is null or signup_method in ('phone', 'email'));
  end if;
end $$;

create index if not exists idx_profiles_pilot on profiles(pilot_cohort) where pilot_cohort is not null;

-- ── Product approval fields ─────────────────────────────────────────────────
-- Added as 'approved' so every existing row is grandfathered live, then new rows default to 'pending'.
alter table products
  add column if not exists status text not null default 'approved',
  add column if not exists seller_hidden boolean not null default false,
  add column if not exists review_note text,
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid references profiles(id),
  add column if not exists submitted_at timestamptz,
  add column if not exists auto_published boolean not null default false,
  add column if not exists auto_published_at timestamptz;

alter table products alter column status set default 'pending';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'products_status_check') then
    alter table products add constraint products_status_check
      check (status in ('pending', 'approved', 'rejected'));
  end if;
end $$;

create index if not exists idx_products_status_pending on products(submitted_at) where status = 'pending';
create index if not exists idx_products_auto_published on products(auto_published_at desc) where auto_published;
create index if not exists idx_products_vendor_status on products(vendor_id, status);

-- ── One-time phone codes for seller sign-up ─────────────────────────────────
-- Only a keyed hash of the code is stored. Server-only: RLS on, no policies.
create table if not exists seller_otps (
  id uuid primary key default gen_random_uuid(),
  phone text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_seller_otps_phone on seller_otps(phone, created_at desc);
alter table seller_otps enable row level security;

-- ── Helpers ─────────────────────────────────────────────────────────────────
create or replace function peza_is_moderator() returns boolean
language sql stable as $$ select coalesce(current_setting('peza.moderator', true), '') = 'on' $$;

-- plpgsql so these compile on a plain Postgres that has no auth.uid() (tests).
create or replace function peza_is_admin() returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  return exists (select 1 from profiles where id = (select auth.uid()) and role = 'admin');
end $$;

create or replace function peza_seller_is_approved(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = uid and seller_status = 'approved')
$$;

-- Makes a seller trusted once 3 of their products were approved by an admin.
-- Never re-trusts someone an admin removed (trust_revoked_at); an admin can grant it back by hand.
create or replace function peza_refresh_trust(v uuid) returns void
language sql security definer set search_path = public as $$
  update profiles set trusted_seller = true, trusted_at = now()
  where id = v and not trusted_seller and trust_revoked_at is null and seller_status = 'approved'
    and (select count(*) from products where vendor_id = v and status = 'approved' and reviewed_by is not null) >= 3
$$;

-- ── The guard ───────────────────────────────────────────────────────────────
create or replace function products_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_trusted boolean := false;
  v_changed boolean;
begin
  -- PEZA's own stock (no vendor) is not subject to seller approval: it is live unless set otherwise.
  if tg_op = 'INSERT' and new.vendor_id is null and new.status = 'pending' then new.status := 'approved'; end if;
  if peza_is_moderator() then return new; end if;

  if tg_op = 'INSERT' then
    if new.vendor_id is null then return new; end if;
    select (trusted_seller and seller_status = 'approved') into v_trusted from profiles where id = new.vendor_id;
    v_trusted := coalesce(v_trusted, false);
    new.status := case when v_trusted then 'approved' else 'pending' end;
    new.auto_published := v_trusted;
    new.auto_published_at := case when v_trusted then now() end;
    new.submitted_at := now();
    new.review_note := null; new.reviewed_at := null; new.reviewed_by := null;
    new.featured := false; new.is_deal := false; new.rating := 0; new.review_count := 0;
    return new;
  end if;

  -- UPDATE
  if old.vendor_id is null then return new; end if;            -- PEZA's own stock
  new.vendor_id := old.vendor_id;
  new.featured := old.featured; new.is_deal := old.is_deal;
  new.rating := old.rating; new.review_count := old.review_count;
  new.review_note := old.review_note; new.reviewed_at := old.reviewed_at; new.reviewed_by := old.reviewed_by;
  new.auto_published := old.auto_published; new.auto_published_at := old.auto_published_at;
  new.submitted_at := old.submitted_at;
  new.is_active := old.is_active and new.is_active;            -- a vendor can hide, never re-enable
  new.status := old.status;                                    -- a vendor can never change status directly

  v_changed := (new.name, new.description, new.image, new.real_photo, new.category_id, new.category_slug)
    is distinct from (old.name, old.description, old.image, old.real_photo, old.category_id, old.category_slug);
  if v_changed then
    select (trusted_seller and seller_status = 'approved') into v_trusted from profiles where id = new.vendor_id;
    v_trusted := coalesce(v_trusted, false);
    -- Changing what shoppers see goes back to review, unless a trusted seller edits a live product.
    if old.status = 'rejected' or (old.status = 'approved' and not v_trusted) then
      new.status := 'pending';
      new.submitted_at := now();
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_products_guard on products;
create trigger trg_products_guard before insert or update on products
  for each row execute function products_guard();

create or replace function products_after_approval() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform peza_refresh_trust(new.vendor_id);
  return null;
end $$;

drop trigger if exists trg_products_after_approval on products;
create trigger trg_products_after_approval after update of status on products
  for each row
  when (new.status = 'approved' and old.status is distinct from 'approved' and new.reviewed_by is not null and new.vendor_id is not null)
  execute function products_after_approval();

-- Helpers are for policies and triggers only: nobody calls them over the REST API.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function peza_refresh_trust(uuid) from public, anon, authenticated;
    revoke all on function peza_is_moderator() from public;
    grant execute on function peza_is_moderator() to anon, authenticated;
    grant execute on function peza_is_admin() to anon, authenticated;
    grant execute on function peza_seller_is_approved(uuid) to anon, authenticated;
  end if;
end $$;

-- ── Row level security (Supabase only: needs auth.uid() and the anon/authenticated roles) ──
do $$
begin
  if to_regprocedure('auth.uid()') is null or not exists (select 1 from pg_roles where rolname = 'anon') then
    raise notice 'Not a Supabase database: skipping products RLS policies';
    return;
  end if;

  alter table products enable row level security;

  drop policy if exists "Public can view products" on products;
  drop policy if exists "Approved vendors can manage own products" on products;
  drop policy if exists "Public can view live products" on products;
  drop policy if exists "Vendors can view own products" on products;
  drop policy if exists "Admins can view all products" on products;
  drop policy if exists "Approved vendors can add own products" on products;
  drop policy if exists "Approved vendors can edit own products" on products;
  drop policy if exists "Approved vendors can delete own products" on products;

  create policy "Public can view live products" on products for select to anon, authenticated
    using (status = 'approved' and is_active and not seller_hidden
           and (vendor_id is null or peza_seller_is_approved(vendor_id)));
  create policy "Vendors can view own products" on products for select to authenticated
    using (vendor_id = (select auth.uid()));
  create policy "Admins can view all products" on products for select to authenticated
    using (peza_is_admin());
  create policy "Approved vendors can add own products" on products for insert to authenticated
    with check (vendor_id = (select auth.uid()) and peza_seller_is_approved((select auth.uid())));
  create policy "Approved vendors can edit own products" on products for update to authenticated
    using (vendor_id = (select auth.uid()))
    with check (vendor_id = (select auth.uid()) and peza_seller_is_approved((select auth.uid())));
  create policy "Approved vendors can delete own products" on products for delete to authenticated
    using (vendor_id = (select auth.uid()) and peza_seller_is_approved((select auth.uid())));

  -- Nobody on the public API needs these on products; RLS does not stop TRUNCATE.
  revoke truncate, trigger, references on products from anon, authenticated;
  revoke insert, update, delete on products from anon;
end $$;
