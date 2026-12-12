/* Read access for the Buyer Database page.

   Every marketing_ table was created with row-level security on and no
   policy at all, which means service_role only: the extraction scripts
   could write but a browser could read nothing. That is why the app showed
   old data no matter which project it pointed at.

   SELECT only, and granted to authenticated rather than anon: the
   publishable key ships inside the JavaScript bundle, so a policy on anon
   would put the whole buyer list -- twelve thousand contacts, their phone
   numbers and every quote taken from private mail -- behind nothing but a
   URL. Staff sign in; the page reads; nobody writes from the browser.

   marketing_messages is excluded on purpose. It holds the full text of
   every email in these mailboxes, which the page has no need of: the
   quotes the page shows are already copied into marketing_buyer_evidence.
   Granting it would hand a logged-in account the entire mail archive. */

do $$
declare
  readable text[] := array[
    'marketing_buyers',
    'marketing_companies',
    'marketing_buyer_evidence',
    'marketing_buyer_threads',
    'marketing_buyer_samples',
    'marketing_buyer_quotations',
    'marketing_buyer_orders',
    'marketing_excluded_senders',
    'marketing_mailboxes',
    'marketing_scan_runs',
    'marketing_gemini_usage'
  ];
  t text;
begin
  foreach t in array readable loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_read', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

grant select on public.marketing_gemini_spend to authenticated;
