-- Tell a finished header pass apart from one that never started.
--
-- The cursor is null in both cases, so a rerun of a completed mailbox would
-- read the whole five years again from the top: tens of thousands of Gmail
-- calls to rediscover messages already stored. The flag is what makes the
-- second phase resumable on its own.

alter table marketing_scan_runs
  add column if not exists headers_complete boolean not null default false;
