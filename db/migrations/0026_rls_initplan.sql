-- Wrap auth.uid() in (select ...) inside existing RLS policies so Postgres evaluates it once per
-- query instead of once per row (Supabase linter 0003_auth_rls_initplan). Behaviour is unchanged.
-- Safe to re-run, and a no-op where the policies don't exist (PGlite / local Postgres).
do $$
declare
  p record;
  new_qual text;
  new_check text;
  stmt text;
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and tablename in ('chilimba_circles','chilimba_contributions','chilimba_members','chilimba_payouts',
                        'message_threads','messages','notifications','rider_locations','thread_members')
      and (coalesce(qual,'') ~ 'auth\.uid\(\)' or coalesce(with_check,'') ~ 'auth\.uid\(\)')
      and coalesce(qual,'') !~* 'select auth\.uid\(\)'
      and coalesce(with_check,'') !~* 'select auth\.uid\(\)'
  loop
    new_qual  := regexp_replace(p.qual,       'auth\.uid\(\)', '(select auth.uid())', 'g');
    new_check := regexp_replace(p.with_check, 'auth\.uid\(\)', '(select auth.uid())', 'g');
    stmt := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
    if new_qual  is not null then stmt := stmt || ' using (' || new_qual || ')'; end if;
    if new_check is not null then stmt := stmt || ' with check (' || new_check || ')'; end if;
    execute stmt;
  end loop;
end $$;
