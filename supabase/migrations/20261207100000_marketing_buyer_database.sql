-- The buyer database, built from the COTONEX extraction requirement.
--
-- Fresh start on the ctx-marketing project. Three principles, taken from the
-- document rather than invented here:
--
--   1. Capture every buyer (PDF p.1). There is no approval gate and no score
--      threshold: anything not provably a robot, a newsletter or a vendor is
--      a buyer. "Potential buyer - verify" is a label, never a blocker.
--   2. Never guess (PDF p.3, p.4). A field is filled from evidence or left
--      null. Every extracted value carries the quote that proves it, so any
--      record traces back to its source email.
--   3. Keep history (PDF p.2). `stage` is where a buyer is now; `stage_tags`
--      is everywhere they have been. The second is never overwritten.
--
-- Messages are stored, not just their conclusions. Extraction will be
-- rewritten several times and re-reading Gmail costs hours and quota, so the
-- text is kept and re-extracted locally.

create extension if not exists citext;

/* ------------------------------------------------------------ marketing_mailboxes -- */

-- The inboxes we scan. Reyvanth and Ramesh today, more later.
create table marketing_mailboxes (
  email            citext primary key,
  owner_name       text,
  active           boolean not null default true,
  -- Oldest mail to read. Null means the whole history, which is the
  -- requirement's default: "from the oldest available email to the latest".
  scan_from        date,
  last_scanned_at  timestamptz,
  created_at       timestamptz not null default now()
);

comment on column marketing_mailboxes.scan_from is
  'Null scans the entire history. Set only to deliberately limit a run.';

/* ------------------------------------------------------------ scan runs -- */

create type marketing_scan_status as enum ('fetching', 'extracting', 'complete', 'failed');

create table marketing_scan_runs (
  id               uuid primary key default gen_random_uuid(),
  mailbox          citext not null references marketing_mailboxes (email) on delete cascade,
  status           marketing_scan_status not null default 'fetching',
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  messages_read    integer not null default 0,
  senders_found    integer not null default 0,
  buyers_found     integer not null default 0,
  -- Gmail page token, so an interrupted run resumes instead of restarting.
  cursor           text,
  error            text,
  stats            jsonb not null default '{}'::jsonb
);

create index marketing_scan_runs_mailbox_idx on marketing_scan_runs (mailbox, started_at desc);

/* ------------------------------------------------------------- marketing_messages -- */

-- Every message read, kept verbatim. Extraction reads from here, never from
-- Gmail, so the rules can be rewritten and re-run for nothing.
create table marketing_messages (
  id               text primary key,
  mailbox          citext not null references marketing_mailboxes (email) on delete cascade,
  thread_id        text not null,
  from_email       citext not null,
  from_name        text,
  to_emails        citext[] not null default '{}',
  cc_emails        citext[] not null default '{}',
  subject          text,
  sent_at          timestamptz not null,
  -- True when the buyer wrote it, false when COTONEX did. Every direction-
  -- sensitive rule depends on this: "please send a sample" and "the sample
  -- has been sent" share a noun and mean opposite things.
  inbound          boolean not null,
  body             text,
  attachments      text[] not null default '{}',
  labels           text[] not null default '{}',
  fetched_at       timestamptz not null default now()
);

create index marketing_messages_thread_idx  on marketing_messages (thread_id, sent_at);
create index marketing_messages_from_idx    on marketing_messages (from_email);
create index marketing_messages_mailbox_idx on marketing_messages (mailbox, sent_at desc);

/* ------------------------------------------------------------ marketing_companies -- */

-- PDF p.3 Company details, p.3 Location, p.4 output tab 2.
-- One row per company. Several people from one company stay separate
-- contacts linked here (PDF p.3 cleaning rules).
create table marketing_companies (
  id               uuid primary key default gen_random_uuid(),
  domain           citext unique,
  name             text,
  brand            text,
  website          text,
  company_type     text,
  country_code     text check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  country          text,
  city             text,
  address          text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

/* --------------------------------------------------------------- stages -- */

-- The fifteen categories of PDF p.2, in the order the document lists them.
create type marketing_buyer_stage as enum (
  'new_enquiry',
  'active',
  'awaiting_buyer_reply',
  'sample_requested',
  'sample_sent',
  'sample_feedback',
  'quotation',
  'order_received',
  'repeat_buyer',
  'past_buyer',
  'dormant',
  'not_interested',
  'future_follow_up',
  'trade_fair_lead',
  'potential_verify'
);

create type marketing_lead_source as enum (
  'email',
  'website_enquiry',
  'system_forwarded_enquiry',
  'trade_fair',
  'referral',
  'outbound',
  'unknown'
);

/* ----------------------------------------------------------- the marketing_buyers -- */

-- PDF p.3 sections 3, p.4 output tab 1. One row per unique email address.
create table marketing_buyers (
  id                   uuid primary key default gen_random_uuid(),
  email                citext not null unique,
  company_id           uuid references marketing_companies (id) on delete set null,

  -- Person
  full_name            text,
  designation          text,
  department           text,
  phone                text,
  -- Separate from phone on purpose: the document says do not assume a phone
  -- number is also a WhatsApp number.
  whatsapp             text,
  other_emails         citext[] not null default '{}',
  -- info@ / purchasing@ belongs to a company, not to a named person.
  shared_address       boolean not null default false,

  -- Status (PDF p.2). stage is now; stage_tags is history and is additive.
  stage                marketing_buyer_stage,
  stage_tags           marketing_buyer_stage[] not null default '{}',
  stage_reason         text,

  -- Communication record
  first_contact_at     timestamptz,
  last_email_at        timestamptz,
  last_reply_at        timestamptz,
  last_subject         text,
  summary              text,
  thread_count         integer not null default 0,
  message_count        integer not null default 0,
  inbound_count        integer not null default 0,

  -- Interests (PDF p.3)
  product_categories   text[] not null default '{}',
  products             text[] not null default '{}',
  materials            text[] not null default '{}',
  gsm                  text[] not null default '{}',
  sizes                text[] not null default '{}',
  colours              text[] not null default '{}',
  prints               text[] not null default '{}',
  other_specs          text[] not null default '{}',
  certifications       text[] not null default '{}',

  source               marketing_lead_source not null default 'unknown',
  source_evidence      text,

  -- Next action (PDF p.4)
  next_action          text,
  next_action_owner    text check (next_action_owner in ('cotonex', 'buyer', 'nobody')),
  -- Only when a date was actually agreed in writing. Never computed.
  follow_up_at         timestamptz,
  merchandiser         text,

  -- Marketing permission (PDF p.3). Blocks every campaign, no exception.
  opted_out            boolean not null default false,
  opt_out_evidence     text,

  -- A real buyer recovered from an automated web-form notification
  -- (PDF p.3: do not discard these, extract the original buyer).
  forwarded_from       jsonb,

  first_seen_mailbox   citext references marketing_mailboxes (email) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create index marketing_buyers_company_idx   on marketing_buyers (company_id);
create index marketing_buyers_stage_idx     on marketing_buyers (stage);
create index marketing_buyers_opted_out_idx on marketing_buyers (opted_out) where opted_out;
create index marketing_buyers_products_idx  on marketing_buyers using gin (product_categories);
create index marketing_buyers_tags_idx      on marketing_buyers using gin (stage_tags);

/* --------------------------------------------------------- the evidence -- */

-- PDF p.4 "Source reference": every field traces back to the email it came
-- from. This is also the hallucination guard - a model answer whose quote is
-- not found in the message text is rejected before it is ever stored.
create table marketing_buyer_evidence (
  id               uuid primary key default gen_random_uuid(),
  buyer_id         uuid not null references marketing_buyers (id) on delete cascade,
  field            text not null,
  value            text,
  quote            text,
  message_id       text references marketing_messages (id) on delete set null,
  subject          text,
  message_date     timestamptz,
  extractor        text not null check (extractor in ('header', 'rule', 'gemini')),
  confidence       text check (confidence in ('high', 'medium', 'low')),
  created_at       timestamptz not null default now()
);

create index marketing_buyer_evidence_buyer_idx on marketing_buyer_evidence (buyer_id, field);

/* ----------------------------------------------------------- the trades -- */

-- PDF p.4 output tab 3.
create table marketing_buyer_threads (
  id               uuid primary key default gen_random_uuid(),
  buyer_id         uuid not null references marketing_buyers (id) on delete cascade,
  thread_id        text not null,
  subject          text,
  first_at         timestamptz,
  last_at          timestamptz,
  message_count    integer not null default 0,
  inbound_count    integer not null default 0,
  outbound_count   integer not null default 0,
  topics           text[] not null default '{}',
  outcome          text,
  summary          text,
  unique (buyer_id, thread_id)
);

-- PDF p.4 Samples.
create table marketing_buyer_samples (
  id               uuid primary key default gen_random_uuid(),
  buyer_id         uuid not null references marketing_buyers (id) on delete cascade,
  requested_at     timestamptz,
  sent_at          timestamptz,
  product          text,
  courier          text,
  tracking         text,
  status           text,
  feedback         text,
  pending_changes  text,
  source           jsonb
);

-- PDF p.4 Quotation.
create table marketing_buyer_quotations (
  id                uuid primary key default gen_random_uuid(),
  buyer_id          uuid not null references marketing_buyers (id) on delete cascade,
  requested_at      timestamptz,
  sent_at           timestamptz,
  reference         text,
  product           text,
  quantity          text,
  moq               text,
  price             text,
  currency          text,
  valid_until       text,
  negotiation_notes text,
  source            jsonb
);

-- PDF p.4 Orders. Confirmed orders are kept apart from enquiries and
-- estimates, as the document asks.
create table marketing_buyer_orders (
  id               uuid primary key default gen_random_uuid(),
  buyer_id         uuid not null references marketing_buyers (id) on delete cascade,
  po_number        text,
  ordered_at       timestamptz,
  product          text,
  quantity         text,
  value            text,
  currency         text,
  status           text,
  shipment_info    text,
  confirmed        boolean not null default false,
  source           jsonb
);

create index marketing_buyer_samples_idx    on marketing_buyer_samples (buyer_id);
create index marketing_buyer_quotations_idx on marketing_buyer_quotations (buyer_id);
create index marketing_buyer_orders_idx     on marketing_buyer_orders (buyer_id);

/* -------------------------------------------------------- the exclusions -- */

-- Why a correspondent was NOT made a buyer. Kept rather than discarded so a
-- miss can be found and argued with: the requirement's hardest rule is that
-- no genuine buyer is lost, and that can only be checked against a list of
-- what was thrown away.
create table marketing_excluded_senders (
  email            citext primary key,
  reason           text not null,
  detail           text,
  message_count    integer not null default 0,
  mailbox          citext references marketing_mailboxes (email) on delete set null,
  excluded_at      timestamptz not null default now()
);

/* ------------------------------------------------------- do-not-contact -- */

-- Separate from marketing_buyers.opted_out and never deleted, so that wiping and
-- rescanning the buyer table can never resurrect someone who asked us to
-- stop. This table outlives every scan.
create table marketing_suppressions (
  email            citext primary key,
  reason           text,
  evidence         text,
  created_at       timestamptz not null default now()
);

/* ------------------------------------------------------------ the spend -- */

-- What the extraction costs. One row per model call, so a run's bill is a
-- sum and not a guess.
create table marketing_gemini_usage (
  id               uuid primary key default gen_random_uuid(),
  scan_run_id      uuid references marketing_scan_runs (id) on delete set null,
  buyer_email      citext,
  model            text not null,
  prompt_tokens    integer not null default 0,
  output_tokens    integer not null default 0,
  -- Filled from the model's published per-million rates, which are stored in
  -- the caller rather than here so a price change is a config edit.
  cost_usd         numeric(12, 6) not null default 0,
  ok               boolean not null default true,
  error            text,
  called_at        timestamptz not null default now()
);

create index marketing_gemini_usage_run_idx on marketing_gemini_usage (scan_run_id, called_at);

create or replace view marketing_gemini_spend as
  select
    model,
    count(*)                      as calls,
    count(*) filter (where not ok) as failures,
    sum(prompt_tokens)            as prompt_tokens,
    sum(output_tokens)            as output_tokens,
    round(sum(cost_usd), 4)       as cost_usd
  from marketing_gemini_usage
  group by model;

/* ----------------------------------------------------------------- seed -- */

insert into marketing_mailboxes (email, owner_name, scan_from) values
  ('reyvanth@cotonex.com', 'Reyvanth', null)
on conflict (email) do nothing;

/* ---------------------------------------------------------------- access -- */

-- Granted table by table, not with a blanket "all tables in schema public".
-- This schema is shared with 172 ERP tables that belong to another team, and
-- a wildcard grant here would silently widen access to all of them.

do $$
declare t text;
begin
  foreach t in array array[
    'marketing_mailboxes', 'marketing_scan_runs', 'marketing_messages',
    'marketing_companies', 'marketing_buyers', 'marketing_buyer_evidence',
    'marketing_buyer_threads', 'marketing_buyer_samples',
    'marketing_buyer_quotations', 'marketing_buyer_orders',
    'marketing_excluded_senders', 'marketing_suppressions',
    'marketing_gemini_usage'
  ] loop
    execute format('grant all privileges on table public.%I to service_role', t);
    -- RLS on with no policies: service_role passes, everyone else is refused.
    -- These rows are real buyer contact details; the only way in is the
    -- service key in secrets/.
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

grant select on public.marketing_gemini_spend to service_role;
