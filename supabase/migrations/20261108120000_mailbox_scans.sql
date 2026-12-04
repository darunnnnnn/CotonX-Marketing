-- Where a mailbox scan has got to.
--
-- A five-year mailbox is a job of many hours, and for all of those hours the
-- Mailboxes page used to show nothing for it - the buyers only land in
-- discovered_senders once the whole scan has finished. Someone opening the
-- page could not tell "still working" from "never started" from "broke at
-- 2am", and the honest answer to all three was a blank.
--
-- One row per mailbox, overwritten as the scan advances. It describes a
-- process rather than recording history, so there is nothing to accumulate.
--
-- Written only by the scan's reporter, running with the project's own
-- credentials. The app gets read access and nothing else: a progress bar
-- that any signed-in user could edit would be a progress bar that could lie.

create table if not exists mailbox_scans (
  mailbox          text primary key,
  status           text not null
                   check (status in ('collecting', 'processing', 'complete', 'stalled')),
  -- What the scan is doing in words a person would use.
  phase            text,
  messages_read    integer not null default 0,
  -- The scan reads newest to oldest, so progress is how far back it has got.
  oldest_reached   date,
  newest_date      date,
  target_date      date,
  -- Share of the date range covered. Exact, because both ends are known.
  percent          numeric(5, 2) not null default 0,
  -- Messages per second, measured over the recent past, not a guess.
  rate_per_sec     numeric(8, 2),
  -- A forecast, and labelled as one on screen: it assumes the older mail is
  -- about as dense as what has been read so far.
  eta_seconds      integer,
  estimated_total  integer,
  note             text,
  started_at       timestamptz,
  updated_at       timestamptz not null default now()
);

comment on table mailbox_scans is
  'Live progress of each mailbox scan, overwritten as it runs. Read by the Mailboxes page; written only by scripts/report-progress.mjs.';

alter table mailbox_scans enable row level security;

create policy mailbox_scans_read on mailbox_scans
  for select to authenticated using (true);

grant select on mailbox_scans to authenticated;
