/* Close the anonymous door on every view and function in the marketing schema.
 *
 * A view runs as its owner and does not apply the base table's row-level
 * security, and Supabase grants every new object in public to anon by
 * default. So granting a view to authenticated did not take it away from
 * anon: marketing_buyer_messages — the full text of buyer email — was
 * readable with the publishable key that ships inside the app's JavaScript.
 *
 * Revoked from anon and public explicitly, and default privileges changed so
 * the next marketing_ view or function is not born open.
 */

revoke all on marketing_buyer_messages   from anon, public;
revoke all on marketing_mailbox_coverage from anon, public;
revoke all on marketing_gemini_spend     from anon, public;

revoke all on function marketing_dashboard_counts() from anon, public;
revoke all on function marketing_merchandisers()    from anon, public;
revoke all on function marketing_inactivity_days()  from anon, public;
revoke all on function marketing_refresh_derived()  from anon, public, authenticated;

grant select on marketing_buyer_messages, marketing_mailbox_coverage, marketing_gemini_spend to authenticated;
grant execute on function marketing_dashboard_counts(), marketing_merchandisers(), marketing_inactivity_days() to authenticated;

-- Every marketing_ table too, in case one was created before RLS was on.
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename like 'marketing\_%' loop
    execute format('revoke all on public.%I from anon', t.tablename);
  end loop;
end $$;
