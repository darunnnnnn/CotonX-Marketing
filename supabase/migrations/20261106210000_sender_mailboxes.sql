-- Which mailbox each buyer was found in.
--
-- Discovery has so far answered "who are our buyers" and not "whose contact
-- is this", which is the question anyone actually asks when they open the
-- list: Reyvanth's buyers are his relationships, and the merchandisers' are
-- theirs. Without this the eight connected mailboxes collapse into one
-- undifferentiated pile the moment the second one is scanned.
--
-- An array rather than a column, because a buyer who writes to two people is
-- the normal case and the interesting one — it says the relationship belongs
-- to the company rather than to one salesperson. Recording only the last
-- mailbox to see them would quietly destroy that.

alter table discovered_senders
  add column if not exists mailboxes text[] not null default '{}';

comment on column discovered_senders.mailboxes is
  'Every connected mailbox this sender has corresponded with, e.g. {reyvanth@cotonex.com}. Empty for rows discovered through the ERP scan, which reads the shared log rather than any one mailbox.';

-- The list page filters by mailbox on every view, and a sequential scan over
-- the whole table to answer "whose are these" gets slower with every mailbox
-- connected. GIN is the index for array containment.
create index if not exists discovered_senders_mailboxes_idx
  on discovered_senders using gin (mailboxes);

-- One row per mailbox, for the page that lists them.
--
-- A view rather than a counts table: the numbers must not be able to drift
-- from the rows they describe, and the cost of being wrong here is someone
-- believing a mailbox was scanned when it was not.
create or replace view mailbox_summary as
  select
    mailbox,
    count(*)                                               as senders,
    count(*) filter (where verdict = 'buyer')              as buyers,
    count(*) filter (where verdict = 'review')             as review,
    count(*) filter (where verdict = 'not_buyer')          as not_buyers,
    count(*) filter (where country_code is not null)       as with_country,
    count(*) filter (where contact_name is not null)       as with_name,
    count(*) filter (where phone is not null)              as with_phone,
    min(last_seen)                                         as earliest,
    max(last_seen)                                         as latest,
    max(scanned_at)                                        as last_scan
  from discovered_senders, unnest(mailboxes) as mailbox
  group by mailbox;

comment on view mailbox_summary is
  'One row per connected mailbox: how many senders it found and how complete their details are. Derived, never stored, so it cannot disagree with discovered_senders.';

-- The view inherits no policies of its own, so it is defined to run as the
-- caller and is reached only through the table's existing row-level security.
alter view mailbox_summary set (security_invoker = on);

grant select on mailbox_summary to authenticated;
