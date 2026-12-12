/* Full message text and attachments (requirements §1, §2, §7).
 *
 * body stays the trimmed text the extraction reads — head and signature,
 * middle dropped — because that is what keeps the model's input, and its
 * cost, bounded. body_full holds the untrimmed text, set only where trimming
 * cut something, and is what a person reads.
 *
 * Attachments are listed for every message (filename, type, size) at no
 * extra Gmail cost, since the body fetch already returns the parts. The
 * files themselves are downloaded only from buyer conversations, and only
 * the kinds that carry commercial detail; an internal payroll spreadsheet
 * has no business being copied into the marketing bucket.
 */

alter table marketing_messages
  add column if not exists body_full           text,
  add column if not exists attachments_scanned boolean not null default false;

create table if not exists marketing_attachments (
  id            uuid primary key default gen_random_uuid(),
  message_id    text not null references marketing_messages (id) on delete cascade,
  part_id       text not null,
  filename      text not null,
  mime_type     text,
  size          integer,
  inline        boolean not null default false,
  -- listed: known, not downloaded · stored: file in the bucket ·
  -- skipped: not a kind we keep · too_large · failed
  status        text not null default 'listed'
                check (status in ('listed', 'stored', 'skipped', 'too_large', 'failed')),
  storage_path  text,
  error         text,
  -- what the extraction read out of the file, each value with its quote
  extracted     jsonb,
  extracted_at  timestamptz,
  created_at    timestamptz not null default now(),
  unique (message_id, part_id)
);

create index if not exists marketing_attachments_message_idx on marketing_attachments (message_id);
create index if not exists marketing_attachments_status_idx  on marketing_attachments (status);

alter table marketing_attachments enable row level security;
revoke all on marketing_attachments from anon, authenticated, public;
-- No policy and no grant: the browser reads attachments through the view below.

/* -------------------------------------------- what the browser reads -- */

/* Same rule as the mail itself: visible only inside a buyer's thread. */
create or replace view marketing_buyer_attachments as
select t.buyer_id, a.id, a.message_id, m.thread_id, a.filename, a.mime_type, a.size,
       a.inline, a.status, a.storage_path, a.extracted, m.sent_at, m.inbound, m.mailbox,
       a.part_id, m.from_email, m.subject
  from marketing_attachments a
  join marketing_messages m on m.id = a.message_id
  join marketing_buyer_threads t on t.thread_id = m.thread_id;

revoke all on marketing_buyer_attachments from anon, public;
grant select on marketing_buyer_attachments to authenticated;

/* The reader shows the full text wherever trimming cut something. Same
   columns, same order — only the expression for body changes. */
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
  coalesce(m.body_full, m.body) as body,
  m.labels
from marketing_messages m
join marketing_buyer_threads t on t.thread_id = m.thread_id;

revoke all on marketing_buyer_messages from anon, public;
grant select on marketing_buyer_messages to authenticated;

/* ------------------------------------------------------------ storage -- */

insert into storage.buckets (id, name, public)
values ('marketing-attachments', 'marketing-attachments', false)
on conflict (id) do update set public = false;

/* A signed-in user may download a stored file only if it belongs to a
   buyer's thread. Decided by a definer function because the user cannot
   read marketing_messages, which the decision needs. */
create or replace function marketing_can_read_attachment(path text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
      from marketing_attachments a
      join marketing_messages m on m.id = a.message_id
      join marketing_buyer_threads t on t.thread_id = m.thread_id
     where a.storage_path = path
  )
$$;

revoke all on function marketing_can_read_attachment(text) from anon, public;
grant execute on function marketing_can_read_attachment(text) to authenticated;

drop policy if exists "marketing attachments: buyer files only" on storage.objects;
create policy "marketing attachments: buyer files only" on storage.objects
  for select to authenticated
  using (bucket_id = 'marketing-attachments' and public.marketing_can_read_attachment(name));
