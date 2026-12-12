/* Signed-in users read the marketing tables; they do not write them.
 *
 * Supabase grants every privilege on every new public table to
 * authenticated by default — UPDATE, DELETE, and TRUNCATE included. Row-level
 * security was the only thing stopping writes, and RLS does not apply to
 * TRUNCATE at all. Grants are now what the browser actually needs and
 * nothing more:
 *
 *   SELECT on every marketing table and view
 *   UPDATE on marketing_settings (the inactivity period), under its policy
 *   corrections only through marketing_correct_buyer(), which logs them
 *
 * Writes from the pipeline use the service role and are unaffected.
 */

do $$
declare r record;
begin
  for r in
    select c.relname, c.relkind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname like 'marketing!_%' escape '!'
       and c.relkind in ('r', 'v', 'm')
  loop
    execute format('revoke all on public.%I from authenticated, anon, public', r.relname);
    if r.relname <> 'marketing_messages' then
      -- marketing_messages stays unreadable: the full text of all company mail.
      -- The browser reads buyer mail only through marketing_buyer_messages.
      execute format('grant select on public.%I to authenticated', r.relname);
    end if;
  end loop;
end $$;

grant update on marketing_settings to authenticated;

-- New marketing objects must not be born writable either.
alter default privileges in schema public revoke all on tables from anon;
