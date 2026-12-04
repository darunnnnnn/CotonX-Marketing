-- Bulk email: broadcasts.
--
-- A campaign in this system is a multi-step sequence that each contact walks
-- through at their own pace. A broadcast is the other shape of outreach: one
-- message, one audience, sent once -- the Sender.net / Mailchimp model.
--
-- They are deliberately separate tables rather than a campaign with a single
-- step, because the questions asked of them differ. A sequence is asked "where
-- is this contact up to"; a broadcast is asked "how did this send perform",
-- which needs per-recipient engagement counters that a sequence has no use for.
--
-- Engagement is stored twice on purpose: as rolled-up counters on the
-- recipient row (what the report screen reads, in one cheap query) and as
-- individual rows in broadcast_clicks (what per-link reporting needs). The
-- counters are maintained by trigger, so the two cannot drift.

-- ---------------------------------------------------------------- enums ----

create type broadcast_status as enum (
  'draft',
  'scheduled',
  'sending',
  'sent',
  'paused',
  'cancelled'
);

-- A recipient's furthest-reached state. Ordered: a click implies an open, so
-- the column holds the strongest signal and the timestamps hold the rest.
create type recipient_status as enum (
  'pending',
  'sent',
  'delivered',
  'opened',
  'clicked',
  'replied',
  'bounced',
  'unsubscribed',
  'complained',
  'failed',
  'skipped'
);

-- ------------------------------------------------------------ broadcasts ----

create table broadcasts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  subject text not null default '',
  preheader text,
  body text not null default '',
  from_name text,
  from_email text,
  reply_to text,
  status broadcast_status not null default 'draft',
  channel channel not null default 'email',
  -- The filter the audience was built from, kept so the audience can be
  -- recalculated and so the report can say who was targeted and why.
  audience jsonb not null default '{}'::jsonb,
  -- Send inside each buyer's local working hours rather than all at once.
  respect_send_window boolean not null default true,
  track_opens boolean not null default true,
  track_clicks boolean not null default true,
  scheduled_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  -- True when no provider was configured and the send was simulated. The
  -- report screen must never present simulated numbers as real ones.
  simulated boolean not null default false,
  created_by uuid references profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint broadcasts_audience_is_object check (jsonb_typeof(audience) = 'object'),
  -- A scheduled broadcast without a time would never send.
  constraint broadcasts_scheduled_has_time check (
    status <> 'scheduled' or scheduled_at is not null
  ),
  -- Nothing leaves the building without a subject line.
  constraint broadcasts_sendable_has_subject check (
    status in ('draft', 'cancelled') or length(trim(subject)) > 0
  )
);

create index broadcasts_status_idx on broadcasts (status, created_at desc);
create index broadcasts_due_idx on broadcasts (scheduled_at) where status = 'scheduled';

create trigger broadcasts_updated_at
  before update on broadcasts
  for each row execute function set_updated_at();

-- ------------------------------------------------------------ recipients ----

create table broadcast_recipients (
  id uuid primary key default gen_random_uuid(),
  broadcast_id uuid not null references broadcasts (id) on delete cascade,
  contact_id uuid not null references contacts (id) on delete cascade,
  -- Denormalised so the report still reads correctly after a contact is
  -- deleted or changes address. A sent email is a historical fact.
  email extensions.citext not null,
  contact_name text,
  company_name text,
  country_code text,
  status recipient_status not null default 'pending',
  -- Per-recipient, because send windows are per country.
  send_at_utc timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  first_opened_at timestamptz,
  last_opened_at timestamptz,
  first_clicked_at timestamptz,
  unsubscribed_at timestamptz,
  bounced_at timestamptz,
  open_count integer not null default 0 check (open_count >= 0),
  click_count integer not null default 0 check (click_count >= 0),
  -- Why this contact was dropped from the send, for status = 'skipped'.
  skip_reason text,
  error text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The same person must not be mailed twice by one broadcast.
  unique (broadcast_id, contact_id)
);

create index broadcast_recipients_broadcast_idx on broadcast_recipients (broadcast_id, status);
create index broadcast_recipients_contact_idx on broadcast_recipients (contact_id);
create index broadcast_recipients_due_idx on broadcast_recipients (send_at_utc)
  where status = 'pending';
create unique index broadcast_recipients_provider_idx
  on broadcast_recipients (provider_message_id)
  where provider_message_id is not null;

create trigger broadcast_recipients_updated_at
  before update on broadcast_recipients
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------- clicks ----

create table broadcast_clicks (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references broadcast_recipients (id) on delete cascade,
  broadcast_id uuid not null references broadcasts (id) on delete cascade,
  url text not null,
  clicked_at timestamptz not null default now()
);

create index broadcast_clicks_broadcast_idx on broadcast_clicks (broadcast_id, clicked_at desc);
create index broadcast_clicks_url_idx on broadcast_clicks (broadcast_id, url);

-- A click is also an open, whether or not the tracking pixel loaded. Image
-- blocking is common enough that counting clicks as opens is the only way the
-- open rate is not systematically understated.
create or replace function apply_broadcast_click()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  update public.broadcast_recipients
     set click_count = click_count + 1,
         first_clicked_at = coalesce(first_clicked_at, new.clicked_at),
         open_count = greatest(open_count, 1),
         first_opened_at = coalesce(first_opened_at, new.clicked_at),
         last_opened_at = greatest(coalesce(last_opened_at, new.clicked_at), new.clicked_at),
         status = case
           -- Never walk a recipient backwards out of a terminal state.
           when status in ('bounced', 'unsubscribed', 'complained', 'failed', 'replied')
             then status
           else 'clicked'::public.recipient_status
         end
   where id = new.recipient_id;
  return new;
end;
$fn$;

create trigger broadcast_clicks_apply
  after insert on broadcast_clicks
  for each row execute function apply_broadcast_click();

-- An unsubscribe is a standing instruction, not a per-broadcast one, so it
-- suppresses the address everywhere. Enforced here rather than only in the
-- app: whatever records it -- webhook, import or a person -- the consequence
-- follows.
create or replace function apply_broadcast_outcome()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  -- Qualified, because this function runs with an empty search_path: an
  -- unqualified type name cannot be resolved there and the function will not
  -- even be created.
  was public.recipient_status := coalesce(old.status, 'pending'::public.recipient_status);
begin
  if new.status = 'unsubscribed' and was <> 'unsubscribed' then
    insert into public.suppressions (value, scope, reason)
    values (new.email, 'email', 'unsubscribe')
    on conflict (value, scope) do nothing;

    update public.contacts set do_not_contact = true where id = new.contact_id;
  end if;

  if new.status = 'complained' and was <> 'complained' then
    insert into public.suppressions (value, scope, reason)
    values (new.email, 'email', 'complaint')
    on conflict (value, scope) do nothing;

    update public.contacts set do_not_contact = true where id = new.contact_id;
  end if;

  -- A hard bounce means the address is wrong; suppressing it stops it quietly
  -- re-entering the next audience.
  if new.status = 'bounced' and was <> 'bounced' then
    insert into public.suppressions (value, scope, reason)
    values (new.email, 'email', 'bounce')
    on conflict (value, scope) do nothing;
  end if;

  return new;
end;
$fn$;

create trigger broadcast_recipients_outcome
  after insert or update of status on broadcast_recipients
  for each row execute function apply_broadcast_outcome();

-- ----------------------------------------------------------------- stats ----

-- One row per broadcast with every headline number the report screen shows,
-- computed in Postgres so the browser never pulls fifty thousand recipient
-- rows just to count them.
create view broadcast_stats
with (security_invoker = true)
as
select
  b.id as broadcast_id,
  count(r.id)::integer as recipients,
  count(*) filter (where r.sent_at is not null)::integer as sent,
  count(*) filter (where r.delivered_at is not null)::integer as delivered,
  count(*) filter (where r.open_count > 0)::integer as opened,
  count(*) filter (where r.click_count > 0)::integer as clicked,
  count(*) filter (where r.status = 'replied')::integer as replied,
  count(*) filter (where r.status = 'bounced')::integer as bounced,
  count(*) filter (where r.status = 'unsubscribed')::integer as unsubscribed,
  count(*) filter (where r.status = 'complained')::integer as complained,
  count(*) filter (where r.status = 'failed')::integer as failed,
  count(*) filter (where r.status = 'skipped')::integer as skipped,
  count(*) filter (where r.status = 'pending')::integer as pending,
  coalesce(sum(r.open_count), 0)::integer as total_opens,
  coalesce(sum(r.click_count), 0)::integer as total_clicks
from broadcasts b
left join broadcast_recipients r on r.broadcast_id = b.id
group by b.id;

-- ------------------------------------------------------------------- RLS ----

alter table broadcasts enable row level security;
alter table broadcast_recipients enable row level security;
alter table broadcast_clicks enable row level security;

create policy "signed-in users read broadcasts"
  on broadcasts for select to authenticated using (true);

create policy "marketing writes broadcasts"
  on broadcasts for all to authenticated
  using (can_write()) with check (can_write());

create policy "signed-in users read broadcast recipients"
  on broadcast_recipients for select to authenticated using (true);

create policy "marketing writes broadcast recipients"
  on broadcast_recipients for all to authenticated
  using (can_write()) with check (can_write());

create policy "signed-in users read broadcast clicks"
  on broadcast_clicks for select to authenticated using (true);

create policy "marketing writes broadcast clicks"
  on broadcast_clicks for all to authenticated
  using (can_write()) with check (can_write());
