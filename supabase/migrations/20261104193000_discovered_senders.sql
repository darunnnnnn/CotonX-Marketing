-- Buyers found in mail the ERP already ingested.
--
-- The ERP asks "is this message an enquiry". That is a different question from
-- "is this correspondent worth a campaign", which is why it has classified
-- 2,330 senders but holds only 160 buyer records. This table holds the answer
-- to the second question, with the evidence that produced it.
--
-- Nothing here is authoritative: a row is a proposal for a human to accept or
-- reject, which is why it carries its signals rather than just a verdict.

create table discovered_senders (
  id uuid primary key default gen_random_uuid(),
  email extensions.citext not null unique,

  -- What the correspondence looks like.
  mails integer not null default 0,
  enquiries integer not null default 0,
  last_seen date,

  -- The verdict and why.
  verdict text not null check (verdict in ('buyer', 'review', 'not_buyer')),
  score integer not null,
  excluded_reason text,
  signals jsonb not null default '[]'::jsonb,

  -- Parsed from the signature. Null is honest; a guess is not.
  contact_name text,
  designation text,
  company text,
  phone text,

  -- Country drives the send window, so it carries its confidence and its
  -- evidence, and a disputed country is recorded as disputed rather than
  -- silently resolved.
  country_code text,
  country_confidence text check (
    country_confidence in ('verified', 'high', 'medium', 'low')
  ),
  country_clues jsonb not null default '[]'::jsonb,
  country_conflict text,

  -- Set when a person accepts or rejects the proposal.
  decision text check (decision in ('accepted', 'rejected')),
  decided_by uuid references profiles (id) on delete set null,
  decided_at timestamptz,

  scanned_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint discovered_senders_country_format
    check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  -- A decision without a decider is how an audit trail quietly rots.
  constraint discovered_senders_decision_is_attributed
    check ((decision is null) = (decided_at is null))
);

create index discovered_senders_verdict_idx on discovered_senders (verdict, score desc);
create index discovered_senders_country_idx on discovered_senders (country_code);
create index discovered_senders_undecided_idx on discovered_senders (score desc)
  where decision is null;

create trigger discovered_senders_updated_at
  before update on discovered_senders
  for each row execute function set_updated_at();

alter table discovered_senders enable row level security;

-- Same posture as the rest of the schema: signed-in staff read and act,
-- anonymous callers get nothing at all.
create policy discovered_senders_read on discovered_senders
  for select to authenticated using (true);

create policy discovered_senders_write on discovered_senders
  for all to authenticated using (true) with check (true);
