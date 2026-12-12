/* Fixes "permission denied for table marketing_companies" (or any other
 * marketing_ table) for signed-in users of the Buyer Database and AI Calls.
 *
 * Run in the ERP project's SQL editor (nsdycdozdnjdtvlgwrei). Safe to run
 * more than once.
 *
 * "Permission denied" is a missing GRANT, not row-level security. A missing
 * RLS policy returns no rows; it does not raise an error. The grant is lost
 * when a table is dropped and created again (a re-run extraction, a restore,
 * reconcile work), because GRANTs belong to the table object.
 *
 * It grants what 20261208191000_marketing_least_privilege.sql intended:
 * SELECT on every marketing_ table and view to authenticated, nothing to anon,
 * and marketing_messages (the full text of all mail) stays unreadable.
 */

-- 1. Look first: which marketing objects can a signed-in user not read?
select c.relname                                           as object,
       case c.relkind when 'r' then 'table' when 'v' then 'view' else 'matview' end as kind,
       has_table_privilege('authenticated', c.oid, 'select') as signed_in_can_read,
       c.relrowsecurity                                    as rls_on,
       exists (select 1 from pg_policies p
                where p.schemaname = 'public' and p.tablename = c.relname
                  and p.cmd in ('SELECT', 'ALL')
                  and ('authenticated' = any (p.roles) or 'public' = any (p.roles))) as has_read_policy
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relname like 'marketing!_%' escape '!'
   and c.relkind in ('r', 'v', 'm')
 order by signed_in_can_read, c.relname;

-- 2. Fix it.
do $$
declare r record;
begin
  for r in
    select c.relname, c.relkind, c.relrowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname like 'marketing!_%' escape '!'
       and c.relkind in ('r', 'v', 'm')
       and c.relname <> 'marketing_messages'
  loop
    execute format('grant select on public.%I to authenticated', r.relname);
    execute format('revoke all on public.%I from anon', r.relname);

    -- A table with RLS on and no read policy would now return zero rows
    -- instead of an error. Give it the same read policy the others have.
    if r.relkind = 'r' and r.relrowsecurity and not exists (
         select 1 from pg_policies p
          where p.schemaname = 'public' and p.tablename = r.relname and p.cmd in ('SELECT', 'ALL'))
    then
      execute format('create policy %I on public.%I for select to authenticated using (true)',
                     r.relname || '_read', r.relname);
    end if;
  end loop;
end $$;

-- Deliberately no ALTER DEFAULT PRIVILEGES: this is the ERP's database, and
-- that would change the defaults for every ERP table too. If a marketing_
-- table is ever recreated, run this file again.

-- 3. Run query 1 again: every row should now say signed_in_can_read = true,
--    except marketing_messages, which is meant to stay false.
