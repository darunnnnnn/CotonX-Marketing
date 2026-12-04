-- Counting discovered senders in the database instead of in the browser.
--
-- The Discovery and Mailboxes screens were written when discovered_senders
-- held a few hundred rows: both fetched the whole table, then counted and
-- filtered it in memory. At 38,847 rows that is about 25 MB of data in 39
-- sequential requests before either screen renders anything at all, and what
-- a person sees in the meantime is a spinner that looks like a hang.
--
-- The counts come from here instead. One round trip, a few milliseconds, and
-- the numbers are of what is in the table rather than of what happened to
-- have arrived.
--
-- Both functions are SECURITY INVOKER, which is the default and is the point:
-- they run as the signed-in user, so row level security applies to them
-- exactly as it does to a direct select. A definer function here would be a
-- way to count rows you are not allowed to read.

/**
 * The headline numbers for the Discovery screen, or for one mailbox.
 *
 * Every tile on that screen in one query. Passing a mailbox narrows all of
 * them to the senders that mailbox contributed.
 */
create or replace function discovery_totals(p_mailbox text default null)
returns table (
  total bigint,
  buyers bigint,
  review bigint,
  not_buyers bigint,
  with_country bigint,
  disputed bigint,
  undecided bigint
)
language sql
stable
set search_path = ''
as $$
  select
    count(*),
    count(*) filter (where d.verdict = 'buyer'),
    count(*) filter (where d.verdict = 'review'),
    count(*) filter (where d.verdict = 'not_buyer'),
    count(*) filter (where d.country_code is not null),
    count(*) filter (where d.country_conflict is not null),
    count(*) filter (where d.decision is null)
  from public.discovered_senders d
  where p_mailbox is null or d.mailboxes @> array[p_mailbox];
$$;

comment on function discovery_totals is
  'Every count the Discovery screen shows, in one query. Optionally narrowed to the senders one mailbox contributed.';

grant execute on function discovery_totals(text) to authenticated;

/**
 * The countries present, busiest first, for the country filter.
 *
 * The list has to describe the whole table rather than the page on screen,
 * or the filter offers only the countries you can already see — which is
 * useless precisely when the list is too long to read.
 */
create or replace function discovery_countries(p_mailbox text default null)
returns table (country_code text, senders bigint)
language sql
stable
set search_path = ''
as $$
  select d.country_code, count(*)
    from public.discovered_senders d
   where d.country_code is not null
     and (p_mailbox is null or d.mailboxes @> array[p_mailbox])
   group by d.country_code
   order by count(*) desc, d.country_code;
$$;

comment on function discovery_countries is
  'Country codes present in discovered_senders with their counts, for the Discovery filter.';

grant execute on function discovery_countries(text) to authenticated;

-- Supports the default view of the Discovery screen -- undecided senders of
-- one verdict, highest score first -- which is otherwise a sort of the whole
-- table on every page of results.
create index if not exists discovered_senders_browse_idx
  on discovered_senders (verdict, score desc, email)
  where decision is null;
