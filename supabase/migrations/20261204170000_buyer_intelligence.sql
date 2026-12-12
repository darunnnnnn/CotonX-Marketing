-- The buying relationship, not just the correspondent.
--
-- discovered_senders has so far answered "is this a buyer, and where are
-- they". The requirement asks for a great deal more about each one: where in
-- the buying process they stand, what they asked for, what we quoted, what
-- they ordered, whether they told us to stop writing, and a pointer back to
-- the email that proves each of those.
--
-- Added to the existing table rather than hung off a new one. A sender is the
-- unit of identity here — one row per unique buyer email ID, which is exactly
-- what §5 asks for — and splitting the facts about one sender across two
-- tables would buy nothing and cost every screen a join.
--
-- The activity lists are jsonb rather than child tables, deliberately. They
-- are produced whole by a scan, rewritten whole by the next scan, and read
-- whole by a screen or an export; nothing ever updates one sample in place or
-- joins across samples from different buyers. A child table would make the
-- scan's single upsert into a transaction with deletes in it, which is how a
-- partially-rewritten buyer happens.

alter table discovered_senders
  -- Where the relationship stands now, and everywhere it has been. The second
  -- is not derivable from the first, which is the point: §2 says to keep the
  -- history instead of overwriting it.
  add column if not exists stage text,
  add column if not exists stage_tags text[] not null default '{}',
  add column if not exists stage_reason text,

  -- The communication record of §3.
  add column if not exists first_contact_at timestamptz,
  add column if not exists last_message_at timestamptz,
  add column if not exists last_reply_at timestamptz,
  add column if not exists last_subject text,
  add column if not exists thread_count integer not null default 0,
  add column if not exists summary text,

  -- Contact and company detail the signature yields.
  add column if not exists website text,
  add column if not exists city text,
  add column if not exists address text,
  add column if not exists whatsapp text,
  add column if not exists company_type text,
  add column if not exists company_type_evidence text,
  -- Every other address this person writes from. §3 asks for the additional
  -- IDs found in From, To and CC, kept with the primary rather than as
  -- orphan rows nobody will ever reconcile.
  add column if not exists other_emails text[] not null default '{}',

  -- §5: info@ is a company, not a person, and must not be attributed to one.
  add column if not exists shared_address boolean not null default false,

  -- §3 buyer interests.
  add column if not exists product_interests text[] not null default '{}',
  add column if not exists materials text[] not null default '{}',
  add column if not exists certifications text[] not null default '{}',
  add column if not exists specifications text[] not null default '{}',

  -- §4 activity. Each row inside carries its own source reference.
  add column if not exists samples jsonb not null default '[]'::jsonb,
  add column if not exists quotations jsonb not null default '[]'::jsonb,
  add column if not exists orders jsonb not null default '[]'::jsonb,
  add column if not exists threads jsonb not null default '[]'::jsonb,
  add column if not exists next_action jsonb,

  add column if not exists lead_source text,
  add column if not exists lead_source_evidence text,

  -- §3 marketing permission. Two columns rather than one: the flag is what
  -- the campaign code checks, and the evidence is what a person needs when
  -- the buyer asks why we wrote to them anyway.
  add column if not exists opted_out boolean not null default false,
  add column if not exists opt_out_evidence jsonb,

  -- §5 again: the real buyer recovered from a form notification.
  add column if not exists forwarded_from jsonb;

-- The fifteen categories, spelled so a typo in a scan cannot invent a
-- sixteenth. Nullable, because a row written before this migration has no
-- stage and pretending otherwise would be a guess.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'discovered_senders_stage_valid'
  ) then
    alter table discovered_senders add constraint discovered_senders_stage_valid
      check (stage is null or stage in (
        'new_enquiry', 'active', 'awaiting_buyer_reply', 'sample_requested',
        'sample_sent', 'sample_feedback', 'quotation', 'order_received',
        'repeat_buyer', 'past_buyer', 'dormant', 'not_interested',
        'future_follow_up', 'trade_fair_lead', 'potential_verify'
      ));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'discovered_senders_lead_source_valid'
  ) then
    alter table discovered_senders add constraint discovered_senders_lead_source_valid
      check (lead_source is null or lead_source in (
        'email', 'system_forwarded_enquiry', 'trade_fair', 'referral', 'outbound'
      ));
  end if;
end $$;

comment on column discovered_senders.stage is
  'Current position in the buying process — one of the fifteen categories of the requirement. Null means never analysed.';
comment on column discovered_senders.stage_tags is
  'Every stage this relationship has ever evidenced, oldest first. History, kept rather than overwritten.';
comment on column discovered_senders.last_reply_at is
  'The last time the BUYER wrote. Distinct from last_message_at, which may be ours — the difference is what says a follow-up is overdue.';
comment on column discovered_senders.opted_out is
  'They asked us to stop. Campaign code must treat this as absolute.';
comment on column discovered_senders.forwarded_from is
  'When a web form or portal forwarded this enquiry, the original buyer recovered from the body: name, email, phone, company, country.';

-- The screens filter on stage and on opt-out constantly, and both are
-- low-cardinality over a large table.
create index if not exists discovered_senders_stage_idx
  on discovered_senders (stage, score desc);

create index if not exists discovered_senders_opted_out_idx
  on discovered_senders (opted_out) where opted_out;

-- Contactable: one place that defines it, so a screen and an export and a
-- campaign cannot each decide differently.
create index if not exists discovered_senders_contactable_idx
  on discovered_senders (verdict, score desc)
  where not opted_out and decision is distinct from 'rejected';

-- Array containment for the interest filters.
create index if not exists discovered_senders_interests_idx
  on discovered_senders using gin (product_interests);
create index if not exists discovered_senders_tags_idx
  on discovered_senders using gin (stage_tags);

/* ------------------------------------------------------- company master -- */

-- One row per company, which the requirement asks for as its own tab.
--
-- Grouped by email domain rather than by the company name in the signature.
-- The name is free text that three colleagues will spell three ways; the
-- domain is the same string for all of them, and it is the thing that
-- actually identifies the business. Free providers are excluded from the
-- grouping: forty buyers at gmail.com are forty companies, not one.
create or replace view company_summary as
  -- The rows this view is built from, with the grouping key computed once.
  with base as (
    select
      s.*,
      split_part(lower(s.email::text), '@', 2) as domain
    from discovered_senders s
    where s.email::text like '%@%'
      and split_part(lower(s.email::text), '@', 2) not in (
        'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in',
        'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'live.com', 'msn.com',
        'aol.com', 'icloud.com', 'me.com', 'gmx.de', 'gmx.net', 'web.de',
        'mail.ru', 'yandex.ru', 'qq.com', '163.com', 'protonmail.com', 'proton.me'
      )
  ),
  -- Interests roll up: the company is interested in whatever any of its
  -- people discussed.
  --
  -- Flattened in its own grouping rather than inside the select below.
  -- `array_agg()` over a text[] column builds a two-dimensional array, and
  -- two things go wrong with that: unnest() flattens every dimension at
  -- once, so the inner unnest() was handed a text and not a list, and
  -- array_agg() refuses outright as soon as two buyers have interest lists
  -- of different lengths. A lateral unnest per row sidesteps both — it
  -- never builds the nested array in the first place.
  interests as (
    select b.domain, array_agg(distinct i) as product_interests
    from base b
    cross join lateral unnest(b.product_interests) as i
    group by b.domain
  )
  select
    b.domain                                                        as domain,
    -- The most common spelling of the name, not an arbitrary one.
    mode() within group (order by b.company)                        as name,
    mode() within group (order by b.country_code)                   as country_code,
    mode() within group (order by b.company_type)                   as company_type,
    mode() within group (order by b.website)                        as website,
    mode() within group (order by b.city)                           as city,
    count(*)                                                        as contacts,
    count(*) filter (where b.verdict = 'buyer')                     as buyers,
    count(*) filter (where not b.shared_address)                    as named_people,
    count(*) filter (where b.shared_address)                        as shared_addresses,
    count(*) filter (where b.opted_out)                             as opted_out,
    sum(b.mails)                                                    as mails,
    min(b.first_contact_at)                                         as first_contact_at,
    max(b.last_message_at)                                          as last_message_at,
    max(b.last_reply_at)                                            as last_reply_at,
    array_agg(distinct b.email::text order by b.email::text)        as emails,
    coalesce(i.product_interests, '{}')                             as product_interests,
    bool_or(b.stage_tags @> array['order_received'])                as has_ordered
  from base b
  left join interests i on i.domain = b.domain
  -- i.product_interests joins at most one row per domain, so grouping by it
  -- as well changes nothing about the grouping and keeps it selectable.
  group by b.domain, i.product_interests;

comment on view company_summary is
  'One row per company, grouped by email domain. Free providers are excluded: those contacts are companies of one and belong only in the contact master.';

alter view company_summary set (security_invoker = on);
grant select on company_summary to authenticated;

/* ----------------------------------------------------------- stage counts -- */

-- The stage filter needs the counts for the whole table, not for the page on
-- screen, and PostgREST will not group. Same shape and same reasoning as
-- discovery_countries in the previous migration.
create or replace function discovery_stages(p_mailbox text default null)
returns table (stage text, senders bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select s.stage, count(*) as senders
  from public.discovered_senders s
  where s.stage is not null
    and (p_mailbox is null or s.mailboxes @> array[p_mailbox])
  group by s.stage
  order by count(*) desc;
$$;

grant execute on function discovery_stages(text) to authenticated;

comment on function discovery_stages is
  'Senders per buying stage, for the filter on the discovery screen. Null mailbox means every mailbox.';
