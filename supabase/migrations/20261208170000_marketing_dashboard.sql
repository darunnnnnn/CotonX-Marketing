/* The dashboard the client specified (requirements §5) and the admin
 * inactivity period (§4).
 *
 * The quick views — "buyer contacted us first", "no reply after quotation",
 * "samples in development", "follow-ups due" — each depend on facts spread
 * across messages, quotations, samples and orders. Asked live, every page of
 * the list would join four tables for twelve thousand buyers. Instead the
 * facts are derived once onto the buyer row by marketing_refresh_derived(),
 * which the pipeline runs after every extraction, and each quick view is a
 * plain indexed filter.
 */

/* --------------------------------------------------------- settings -- */

create table if not exists marketing_settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text
);

comment on table marketing_settings is
  'Administrator-configurable marketing settings. inactivity_days: how long without an email before a buyer counts as inactive.';

insert into marketing_settings (key, value)
values ('inactivity_days', '90'::jsonb)
on conflict (key) do nothing;

alter table marketing_settings enable row level security;
drop policy if exists marketing_settings_read on marketing_settings;
create policy marketing_settings_read on marketing_settings for select to authenticated using (true);
drop policy if exists marketing_settings_write on marketing_settings;
create policy marketing_settings_write on marketing_settings for update to authenticated using (true) with check (true);
grant select, update on marketing_settings to authenticated;

create or replace function marketing_inactivity_days() returns integer
language sql stable as $$
  select coalesce((select (value #>> '{}')::integer from marketing_settings where key = 'inactivity_days'), 90)
$$;

/* ------------------------------------------------- derived columns -- */

alter table marketing_buyers
  add column if not exists initiated_by           text check (initiated_by in ('buyer', 'cotonex')),
  add column if not exists first_message_at       timestamptz,
  add column if not exists quotation_sent_at      timestamptz,
  add column if not exists quotation_count        integer not null default 0,
  add column if not exists sample_requested_at    timestamptz,
  add column if not exists sample_sent_at         timestamptz,
  add column if not exists sample_feedback_pending boolean not null default false,
  add column if not exists sample_count           integer not null default 0,
  add column if not exists order_received_at      timestamptz,
  add column if not exists order_count            integer not null default 0,
  add column if not exists no_reply_after_quote   boolean not null default false,
  add column if not exists waiting_on             text check (waiting_on in ('buyer', 'cotonex')),
  add column if not exists product_text           text;

create index if not exists marketing_buyers_initiated_idx  on marketing_buyers (initiated_by);
create index if not exists marketing_buyers_last_email_idx on marketing_buyers (last_email_at);
create index if not exists marketing_buyers_follow_up_idx  on marketing_buyers (follow_up_at);
create index if not exists marketing_buyers_merch_idx      on marketing_buyers (merchandiser);

/* Recomputes every derived fact from the source tables. Idempotent: run it
   as often as you like. */
create or replace function marketing_refresh_derived() returns void
language plpgsql as $$
begin
  -- Who wrote first, read from the mail itself rather than the model.
  update marketing_buyers b
     set initiated_by     = case when f.inbound then 'buyer' else 'cotonex' end,
         first_message_at = f.sent_at
    from (
      select distinct on (t.buyer_id) t.buyer_id, m.inbound, m.sent_at
        from marketing_buyer_threads t
        join marketing_messages m on m.thread_id = t.thread_id
       order by t.buyer_id, m.sent_at
    ) f
   where f.buyer_id = b.id;

  update marketing_buyers b
     set quotation_sent_at = q.sent_at, quotation_count = q.n
    from (select buyer_id, min(sent_at) sent_at, count(*) n
            from marketing_buyer_quotations group by buyer_id) q
   where q.buyer_id = b.id;

  update marketing_buyers b
     set sample_requested_at     = s.requested_at,
         sample_sent_at          = s.sent_at,
         sample_feedback_pending = s.pending,
         sample_count            = s.n
    from (select buyer_id,
                 min(requested_at) requested_at,
                 min(sent_at) sent_at,
                 bool_or(sent_at is not null and coalesce(trim(feedback), '') = '') pending,
                 count(*) n
            from marketing_buyer_samples group by buyer_id) s
   where s.buyer_id = b.id;

  -- Only a buyer's PO number or an explicit confirmation counts as an order
  -- received. An internal order sheet alone does not (requirements §3).
  update marketing_buyers b
     set order_received_at = o.at, order_count = o.n
    from (select buyer_id,
                 min(ordered_at) filter (where po_number is not null or confirmed) at,
                 count(*) filter (where po_number is not null or confirmed) n
            from marketing_buyer_orders group by buyer_id) o
   where o.buyer_id = b.id;

  -- A comparison of two columns, which a list filter cannot express, so it
  -- is decided here.
  update marketing_buyers
     set no_reply_after_quote = quotation_sent_at is not null
                            and (last_reply_at is null or last_reply_at < quotation_sent_at);

  -- Whose turn it is. last_reply_at is the buyer's most recent email and
  -- last_email_at the most recent in either direction, so if the latest
  -- word was the buyer's, COTONEX owes the reply; otherwise the buyer does.
  update marketing_buyers
     set waiting_on = case
           when last_email_at is null then null
           when last_reply_at is not null and last_reply_at >= last_email_at then 'cotonex'
           else 'buyer'
         end;

  update marketing_buyers
     set product_text = lower(array_to_string(
           product_categories || products || materials || prints || certifications, ' '));
end;
$$;

select marketing_refresh_derived();

/* ----------------------------------------------------------- counts -- */

/* Every figure the client listed in §5, in one round trip. Runs as the
   caller, so it sees exactly what their row-level security lets them see. */
create or replace function marketing_dashboard_counts() returns jsonb
language sql stable security invoker as $$
  with b as (select * from marketing_buyers where inbound_count > 0 and is_buyer is not false),
       cutoff as (select now() - make_interval(days => marketing_inactivity_days()) as cut_at)
  select jsonb_build_object(
    'buyers',             (select count(*) from b),
    'buyer_first',        (select count(*) from b where initiated_by = 'buyer'),
    'cotonex_first',      (select count(*) from b where initiated_by = 'cotonex'),
    'quotations_sent',    (select count(*) from b where quotation_sent_at is not null),
    'no_reply_after_quote',(select count(*) from b where no_reply_after_quote),
    'samples_in_development',(select count(*) from b where sample_requested_at is not null and sample_sent_at is null),
    'samples_sent',       (select count(*) from b where sample_sent_at is not null),
    'feedback_pending',   (select count(*) from b where sample_feedback_pending),
    'orders_received',    (select count(*) from b where order_received_at is not null),
    'repeat_buyers',      (select count(*) from b where order_count >= 2 or stage = 'repeat_buyer'),
    'inactive',           (select count(*) from b, cutoff where last_email_at < cutoff.cut_at),
    'follow_ups_due',     (select count(*) from b where follow_up_at <= now()),
    'no_reply_contacts',  (select count(*) from marketing_buyers where inbound_count = 0 and message_count > 0),
    'inactivity_days',    marketing_inactivity_days()
  )
$$;

grant execute on function marketing_dashboard_counts() to authenticated;
grant execute on function marketing_inactivity_days() to authenticated;

/* ------------------------------------------------- mailbox coverage -- */

/* §1: "Show each mailbox's actual start date, end date and last-sync date."
   Read from the stored mail, not from configuration, so it reports what was
   actually imported. Each min/max is one probe of the (mailbox, sent_at)
   index. */
create or replace view marketing_mailbox_coverage as
select
  mb.email as mailbox,
  mb.active,
  (select min(sent_at) from marketing_messages m where m.mailbox = mb.email) as earliest,
  (select max(sent_at) from marketing_messages m where m.mailbox = mb.email) as latest,
  (select count(*)     from marketing_messages m where m.mailbox = mb.email) as messages,
  (select max(coalesce(finished_at, started_at)) from marketing_scan_runs r where r.mailbox = mb.email) as last_synced,
  (select status from marketing_scan_runs r where r.mailbox = mb.email order by started_at desc limit 1) as last_status
from marketing_mailboxes mb;

grant select on marketing_mailbox_coverage to authenticated;

/* Distinct merchandisers for the filter, without downloading the table. */
create or replace function marketing_merchandisers() returns setof text
language sql stable security invoker as $$
  select distinct merchandiser from marketing_buyers
   where merchandiser is not null and trim(merchandiser) <> '' order by 1
$$;
grant execute on function marketing_merchandisers() to authenticated;
