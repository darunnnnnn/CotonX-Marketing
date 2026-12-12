/* The original emails, readable in the browser — but only a buyer's.
 *
 * The client's requirement is explicit: "Keep the complete email thread and
 * allow the user to open the original email from the buyer record. Do not
 * show only an AI summary." Until now the browser could not read
 * marketing_messages at all, and deliberately so: that table holds the full
 * text of every message in every scanned mailbox — 82,345 of them —
 * including internal discussion, personal mail, bank and payroll threads
 * that have nothing to do with a buyer. Granting select on it would hand
 * all of that to anyone who can sign in to the ERP.
 *
 * So the grant goes to a view instead of the table. A message is visible
 * only when its thread is already attached to a buyer in
 * marketing_buyer_threads — which is the same rule that decides whether the
 * buyer appears on the page at all. 65,849 messages qualify; the other
 * 16,496 stay invisible to the browser, reachable only with the service key.
 *
 * The view intentionally runs as its owner (security_invoker off, the
 * default), because that is the mechanism doing the filtering: it reaches
 * past the base table's RLS and re-exposes exactly the gated subset. The
 * Supabase linter flags such views generically; this one is the control,
 * not a hole in it.
 */

create or replace view marketing_buyer_messages as
select
  t.buyer_id,
  m.id,
  m.thread_id,
  m.mailbox,
  m.from_email,
  m.from_name,
  m.to_emails,
  m.cc_emails,
  m.subject,
  m.sent_at,
  m.inbound,
  m.body,
  m.labels
from marketing_messages m
join marketing_buyer_threads t on t.thread_id = m.thread_id;

comment on view marketing_buyer_messages is
  'Original email text, limited to threads belonging to a buyer. The browser reads this; it cannot read marketing_messages.';

grant select on marketing_buyer_messages to authenticated;
