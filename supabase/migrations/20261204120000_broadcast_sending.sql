-- Sending a broadcast for real.
--
-- Until now a broadcast could be composed, have its audience frozen into
-- recipient rows, and be reported on -- but the send itself ran in the
-- browser, which is the wrong place for it twice over. A provider API key
-- cannot be given to a browser, and a send of thirty thousand messages cannot
-- depend on a tab staying open for the hour it takes.
--
-- So the send moves server-side, and this migration is what makes that
-- possible: a way to claim work safely, a record of which provider and which
-- mailbox a broadcast goes out through, and a scheduler that keeps picking the
-- work up until it is finished.
--
-- The shape is a worker queue, because that is what it is. broadcast-send
-- claims a batch, sends it, and returns; pg_cron calls it again a minute
-- later. Nothing holds a long-running connection, nothing is lost if an
-- invocation dies mid-batch, and a send resumes by itself after a deploy, a
-- timeout or a provider outage.

-- -------------------------------------------------------- which provider ----

-- Two ways out of the building, chosen per broadcast rather than globally,
-- because the right answer differs by audience. Mail to people who already
-- know us goes better from the mailbox they have always spoken to; a cold
-- introduction to two thousand strangers does not belong on the domain that
-- carries live customer mail.
alter table broadcasts
  add column if not exists provider text,
  -- Which cotonex.com mailbox the message is sent as. Only meaningful for
  -- Gmail: Resend sends as the verified sending domain.
  add column if not exists sending_mailbox text;

alter table broadcasts
  drop constraint if exists broadcasts_provider_known;
alter table broadcasts
  add constraint broadcasts_provider_known
  check (provider is null or provider in ('resend', 'gmail'));

-- There is deliberately no constraint requiring a mailbox when the provider is
-- Gmail. Half-finished is what a draft is for: someone picks Gmail, then types
-- the address, and a constraint between those two moments would refuse to save
-- their work. A send with no address to send from is refused by the worker,
-- which is the point where it is actually a fault.

comment on column broadcasts.provider is
  'How this broadcast leaves the building: resend (a sending service on its own subdomain) or gmail (impersonating a real cotonex.com mailbox through domain-wide delegation). Null until chosen.';
comment on column broadcasts.sending_mailbox is
  'The cotonex.com mailbox a Gmail send goes out as. Ignored by Resend.';

-- ---------------------------------------------------------------- claims ----

-- Why a claim column and not just "status = sending": because the status of a
-- recipient describes what happened to their message, and "a worker is
-- currently looking at this row" is not that. Overloading the two would mean a
-- crashed worker left rows in a state the report has to explain.
alter table broadcast_recipients
  add column if not exists claimed_at timestamptz,
  -- Counted so a message that makes the provider fail cannot be retried
  -- forever. Three attempts, then it is a failure and says why.
  add column if not exists attempts smallint not null default 0;

comment on column broadcast_recipients.claimed_at is
  'When a send worker took this row. Cleared on success or failure; a claim older than the stale window is taken again, on the assumption the worker died.';
comment on column broadcast_recipients.attempts is
  'How many times sending this one message has been tried. At the limit the row fails rather than being retried forever.';

create index if not exists broadcast_recipients_claimable_idx
  on broadcast_recipients (broadcast_id, send_at_utc)
  where status = 'pending';

/**
 * Takes the next batch of recipients to send to, and marks them taken.
 *
 * `for update skip locked` is the whole point: two workers running at once
 * take different rows rather than racing for the same ones, which is what
 * makes it safe for the scheduler to fire again while a send is still
 * running. Without it, the overlap would mail someone twice.
 *
 * A claim that has gone stale is taken again. The alternative -- trusting that
 * a worker which claimed rows will always come back to them -- strands a
 * broadcast forever the first time a function times out mid-batch.
 */
create or replace function claim_broadcast_recipients(
  p_broadcast uuid,
  p_limit integer default 50,
  p_max_attempts integer default 3,
  p_stale interval default interval '15 minutes'
)
returns setof public.broadcast_recipients
language sql
security definer
set search_path = ''
as $$
  update public.broadcast_recipients r
     set claimed_at = now(),
         attempts = r.attempts + 1
   where r.id in (
     select c.id
       from public.broadcast_recipients c
      where c.broadcast_id = p_broadcast
        and c.status = 'pending'
        -- Per-country send windows live in send_at_utc. A row whose time has
        -- not come is not work yet.
        and (c.send_at_utc is null or c.send_at_utc <= now())
        and (c.claimed_at is null or c.claimed_at < now() - p_stale)
        and c.attempts < p_max_attempts
      order by c.send_at_utc nulls first, c.created_at
      limit p_limit
      for update skip locked
   )
  returning r.*;
$$;

comment on function claim_broadcast_recipients is
  'Claims up to p_limit due recipients of one broadcast for sending and returns them. Service role only: claiming is the act of taking work, not of reading it.';

revoke all on function claim_broadcast_recipients(uuid, integer, integer, interval)
  from public, anon, authenticated;
grant execute on function claim_broadcast_recipients(uuid, integer, integer, interval)
  to service_role;

/** Hands back rows a worker claimed but never got to, so they go out now. */
create or replace function release_broadcast_claims(p_broadcast uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  released integer;
begin
  update public.broadcast_recipients
     set claimed_at = null
   where broadcast_id = p_broadcast
     and status = 'pending'
     and claimed_at is not null;
  get diagnostics released = row_count;
  return released;
end;
$$;

revoke all on function release_broadcast_claims(uuid) from public, anon, authenticated;
grant execute on function release_broadcast_claims(uuid) to service_role;

-- ------------------------------------------------------- open tracking ----

/**
 * Records one open.
 *
 * A separate function rather than an update from the tracking endpoint,
 * because the status arithmetic has to match apply_broadcast_click exactly: a
 * click already counts as an open, and neither must ever walk a recipient
 * backwards out of a state that outranks it.
 */
create or replace function record_broadcast_open(
  p_recipient uuid,
  p_at timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  touched integer;
begin
  update public.broadcast_recipients
     set open_count = open_count + 1,
         first_opened_at = coalesce(first_opened_at, p_at),
         last_opened_at = greatest(coalesce(last_opened_at, p_at), p_at),
         status = case
           -- A click outranks an open, and the terminal states outrank both.
           when status in ('bounced', 'unsubscribed', 'complained', 'failed',
                           'replied', 'clicked')
             then status
           -- An open on something never sent is a tracking pixel being
           -- replayed, or a crawler. It is not evidence of a send.
           when status in ('pending', 'skipped')
             then status
           else 'opened'::public.recipient_status
         end
   where id = p_recipient;

  get diagnostics touched = row_count;
  return touched > 0;
end;
$$;

revoke all on function record_broadcast_open(uuid, timestamptz) from public, anon, authenticated;
grant execute on function record_broadcast_open(uuid, timestamptz) to service_role;

/**
 * Records what the provider says became of one message.
 *
 * Here rather than in the webhook handler so that the ranking rule — a
 * recipient never moves backwards out of a stronger state — is written once
 * and sits beside apply_broadcast_click and record_broadcast_open, which obey
 * the same rule. A webhook arriving out of order is normal, not exceptional:
 * providers retry, and a delivery notification can easily land after the open
 * it preceded.
 */
create or replace function record_broadcast_delivery(
  p_message_id text,
  p_event text,
  p_at timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  touched integer;
begin
  if p_event not in ('delivered', 'bounced', 'complained') then
    return false;
  end if;

  update public.broadcast_recipients
     set delivered_at = case
           when p_event = 'delivered' then coalesce(delivered_at, p_at)
           else delivered_at
         end,
         bounced_at = case
           when p_event = 'bounced' then coalesce(bounced_at, p_at)
           else bounced_at
         end,
         status = case
           -- A bounce or a complaint is the final word on an address and
           -- overrides anything softer, including an open.
           when p_event in ('bounced', 'complained') then p_event::public.recipient_status
           -- Delivery is the weakest signal there is: it must not undo an
           -- open, a click or a reply that has already been recorded.
           when status in ('opened', 'clicked', 'replied', 'bounced',
                           'unsubscribed', 'complained', 'failed')
             then status
           else 'delivered'::public.recipient_status
         end
   where provider_message_id = p_message_id;

  get diagnostics touched = row_count;
  return touched > 0;
end;
$$;

comment on function record_broadcast_delivery is
  'Applies a provider delivery, bounce or complaint notification to the recipient it names. Ignores anything else, so a new provider event type cannot corrupt a status.';

revoke all on function record_broadcast_delivery(text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function record_broadcast_delivery(text, text, timestamptz) to service_role;

/**
 * Takes one person off the list, for good.
 *
 * The suppression and the do-not-contact flag are not set here: the
 * broadcast_recipients_outcome trigger does that, for every route into this
 * state. One place, so an unsubscribe recorded by a webhook and one recorded
 * by a person clicking the link have identical consequences.
 */
create or replace function unsubscribe_broadcast_recipient(p_recipient uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  touched integer;
begin
  update public.broadcast_recipients
     set status = 'unsubscribed',
         unsubscribed_at = coalesce(unsubscribed_at, now())
   where id = p_recipient
     and status <> 'unsubscribed';

  get diagnostics touched = row_count;
  return touched > 0;
end;
$$;

revoke all on function unsubscribe_broadcast_recipient(uuid) from public, anon, authenticated;
grant execute on function unsubscribe_broadcast_recipient(uuid) to service_role;

-- ------------------------------------------------------------ scheduler ----

/**
 * Keeps every unfinished broadcast moving.
 *
 * Runs every minute and does three things: starts a scheduled broadcast whose
 * time has come, pokes the send worker for anything with recipients still
 * waiting, and closes out a broadcast that has nothing left to send.
 *
 * The poke is asynchronous (pg_net), so one slow provider cannot hold up the
 * others and nothing here waits on an Edge Function.
 *
 * Reuses the project_url and service_role_key secrets that the Gmail sync
 * already keeps in Vault -- see set_sync_secret.
 */
create or replace function dispatch_broadcast_sends(p_batch integer default 50)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_url text;
  service_key text;
  due record;
  dispatched integer := 0;
begin
  select decrypted_secret into project_url
    from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into service_key
    from vault.decrypted_secrets where name = 'service_role_key';

  -- Returning rather than raising: this runs unattended every minute, and a
  -- project that has not been configured yet would otherwise fill the cron
  -- log with the same exception forever. broadcast_sending_ready() is how the
  -- app asks whether this is set up, and it answers honestly.
  if project_url is null or service_key is null then
    return -1;
  end if;

  -- A scheduled send becomes a running one when its moment arrives. Done in
  -- SQL rather than by the worker so that the moment is the database's
  -- opinion, not that of whichever machine happened to wake up.
  update public.broadcasts
     set status = 'sending',
         started_at = coalesce(started_at, now())
   where status = 'scheduled'
     and scheduled_at is not null
     and scheduled_at <= now();

  for due in
    select b.id
      from public.broadcasts b
     where b.status = 'sending'
       and exists (
         select 1
           from public.broadcast_recipients r
          where r.broadcast_id = b.id
            and r.status = 'pending'
            and (r.send_at_utc is null or r.send_at_utc <= now())
            and r.attempts < 3
       )
     order by b.started_at
  loop
    perform extensions.net.http_post(
      url := project_url || '/functions/v1/broadcast-send',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || service_key
      ),
      body := jsonb_build_object('broadcastId', due.id, 'batch', p_batch),
      timeout_milliseconds := 150000
    );
    dispatched := dispatched + 1;
  end loop;

  -- Nothing pending and nothing in flight means finished. Closing it here as
  -- well as in the worker covers the case where the last batch's worker died
  -- after sending but before writing the broadcast row.
  update public.broadcasts b
     set status = 'sent',
         completed_at = coalesce(completed_at, now())
   where b.status = 'sending'
     and not exists (
       select 1 from public.broadcast_recipients r
        where r.broadcast_id = b.id and r.status = 'pending' and r.attempts < 3
     );

  return dispatched;
end;
$$;

comment on function dispatch_broadcast_sends is
  'Runs every minute: starts due scheduled broadcasts, pokes the send worker for unfinished ones, and closes out finished ones. Returns how many were poked, or -1 when the Vault secrets are missing.';

revoke all on function dispatch_broadcast_sends(integer) from public, anon, authenticated;

/**
 * Whether unattended sending is actually wired up.
 *
 * The Channels screen needs to tell the truth about this, and the truth lives
 * in Vault and in cron.job -- neither of which a signed-in user can read.
 * Hence a function that answers the question without revealing the secrets.
 */
create or replace function broadcast_sending_ready()
returns table (secrets_set boolean, cron_scheduled boolean, cron_schedule text)
language sql
security definer
set search_path = ''
as $$
  select
    (select count(*) = 2
       from vault.decrypted_secrets
      where name in ('project_url', 'service_role_key')),
    (select count(*) > 0 from cron.job where jobname = 'broadcast-send-dispatch'),
    (select schedule from cron.job where jobname = 'broadcast-send-dispatch');
$$;

comment on function broadcast_sending_ready is
  'Reports whether the scheduled sender has its secrets and its cron entry, without exposing either.';

revoke all on function broadcast_sending_ready() from public, anon;
grant execute on function broadcast_sending_ready() to authenticated, service_role;

-- Every minute. A broadcast of thirty thousand with a fifty-message batch
-- needs six hundred invocations, and anything slower than a minute would make
-- that take days.
select cron.unschedule('broadcast-send-dispatch')
 where exists (select 1 from cron.job where jobname = 'broadcast-send-dispatch');

select cron.schedule(
  'broadcast-send-dispatch',
  '* * * * *',
  $cron$select public.dispatch_broadcast_sends();$cron$
);
