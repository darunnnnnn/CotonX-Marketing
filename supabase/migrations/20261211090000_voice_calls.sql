-- AI voice calling: campaigns, the people to be rung, and what was said.
--
-- Shaped like bulk email: the screen writes a campaign and freezes its list
-- into rows, and a server-side worker (voice-calls) takes rows as it has room.
-- Calls cost money and cannot be unsent, so everything here errs towards not
-- ringing: a claim is atomic, a call whose fate is unknown is never retried,
-- and a number that asked to be left alone is kept in its own table.

create table call_campaigns (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  status         text not null default 'draft'
                 check (status in ('draft', 'running', 'paused', 'completed')),

  -- What the user asked for
  purpose        text not null,
  facts          text not null default '',
  goal           text not null default '',
  questions      text not null default '',
  agent_name     text not null,
  company_name   text not null,
  language       text not null default 'en',

  -- What the agent will say, reviewed before starting
  opening_line   text not null,
  instructions   text not null,

  max_minutes    smallint not null default 4 check (max_minutes between 1 and 15),
  concurrency    smallint not null default 1 check (concurrency between 1 and 10),
  max_attempts   smallint not null default 2 check (max_attempts between 1 and 4),
  -- True when no calling service was configured, so nothing was really dialled.
  simulated      boolean not null default false,
  last_error     text,

  created_at     timestamptz not null default now(),
  started_at     timestamptz,
  completed_at   timestamptz
);

create table call_recipients (
  id                uuid primary key default gen_random_uuid(),
  campaign_id       uuid not null references call_campaigns (id) on delete cascade,
  -- marketing_buyers.id in the other project, so no foreign key. Null when typed in.
  buyer_id          uuid,
  name              text,
  company           text,
  phone             text not null check (phone ~ '^\+[0-9]{8,15}$'),
  country_code      text not null,

  status            text not null default 'queued'
                    check (status in ('queued', 'calling', 'completed', 'no_answer', 'voicemail', 'failed', 'skipped')),
  skip_reason       text,
  attempts          smallint not null default 0,
  claimed_at        timestamptz,
  call_after        timestamptz,

  provider_call_id  text,
  ended_reason      text,
  outcome           text check (outcome in ('interested', 'callback', 'not_interested', 'do_not_call', 'unclear')),
  summary           text,
  transcript        text,
  recording_url     text,
  duration_seconds  integer,
  cost_usd          numeric(10, 4),
  started_at        timestamptz,
  ended_at          timestamptz,
  created_at        timestamptz not null default now(),

  unique (campaign_id, phone)
);

create index call_recipients_queue_idx on call_recipients (campaign_id, call_after) where status = 'queued';
create index call_recipients_provider_idx on call_recipients (provider_call_id);

-- Outlives every campaign.
create table call_do_not_call (
  phone       text primary key,
  reason      text,
  created_at  timestamptz not null default now()
);

alter table call_campaigns enable row level security;
alter table call_recipients enable row level security;
alter table call_do_not_call enable row level security;

create policy "signed-in users read call campaigns" on call_campaigns for select to authenticated using (true);
create policy "marketing writes call campaigns" on call_campaigns for all to authenticated
  using (can_write()) with check (can_write());
create policy "signed-in users read call recipients" on call_recipients for select to authenticated using (true);
create policy "marketing writes call recipients" on call_recipients for all to authenticated
  using (can_write()) with check (can_write());
create policy "signed-in users read do not call" on call_do_not_call for select to authenticated using (true);
create policy "marketing adds do not call" on call_do_not_call for insert to authenticated
  with check (can_write());

grant select, insert, update, delete on call_campaigns, call_recipients to authenticated, service_role;
grant select, insert on call_do_not_call to authenticated, service_role;
revoke all on call_campaigns, call_recipients, call_do_not_call from anon;

-- Takes as many due people as the campaign has free lines. The campaign row is
-- locked first, so two workers cannot both count the same free line.
create or replace function claim_call_recipients(p_campaign uuid)
returns setof public.call_recipients
language plpgsql
security definer
set search_path = ''
as $$
declare
  lines integer;
  busy integer;
begin
  select c.concurrency into lines
    from public.call_campaigns c
   where c.id = p_campaign and c.status = 'running'
     for update;
  if lines is null then
    return;
  end if;

  -- Claimed but never given a call id: the worker died around the moment of
  -- dialling. The phone may have rung, so this is a failure, not a retry.
  update public.call_recipients
     set status = 'failed', ended_reason = 'worker stopped while dialling'
   where campaign_id = p_campaign and status = 'calling'
     and provider_call_id is null and claimed_at < now() - interval '10 minutes';

  select count(*) into busy
    from public.call_recipients
   where campaign_id = p_campaign and status = 'calling';

  return query
  update public.call_recipients r
     set status = 'calling', claimed_at = now(), attempts = r.attempts + 1, provider_call_id = null
   where r.id in (
     select c.id from public.call_recipients c
      where c.campaign_id = p_campaign and c.status = 'queued'
        and (c.call_after is null or c.call_after <= now())
      order by c.call_after nulls first, c.created_at
      limit greatest(lines - busy, 0)
      for update skip locked
   )
  returning r.*;
end;
$$;

revoke all on function claim_call_recipients(uuid) from public, anon, authenticated;
grant execute on function claim_call_recipients(uuid) to service_role;

-- Every minute: poke the worker for each running campaign. Uses the same Vault
-- secrets as the email sender (project_url, service_role_key).
create or replace function dispatch_voice_calls()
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
  select decrypted_secret into project_url from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into service_key from vault.decrypted_secrets where name = 'service_role_key';
  if project_url is null or service_key is null then
    return -1;
  end if;

  for due in
    select c.id from public.call_campaigns c
     where c.status = 'running'
       and exists (
         select 1 from public.call_recipients r
          where r.campaign_id = c.id
            and (r.status = 'calling'
                 or (r.status = 'queued' and (r.call_after is null or r.call_after <= now())))
       )
  loop
    perform extensions.net.http_post(
      url := project_url || '/functions/v1/voice-calls',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || service_key),
      body := jsonb_build_object('action', 'dispatch', 'campaignId', due.id),
      timeout_milliseconds := 120000
    );
    dispatched := dispatched + 1;
  end loop;

  update public.call_campaigns c
     set status = 'completed', completed_at = now()
   where c.status = 'running'
     and not exists (
       select 1 from public.call_recipients r
        where r.campaign_id = c.id and r.status in ('queued', 'calling')
     );

  return dispatched;
end;
$$;

revoke all on function dispatch_voice_calls() from public, anon, authenticated;

select cron.unschedule('voice-call-dispatch')
 where exists (select 1 from cron.job where jobname = 'voice-call-dispatch');

select cron.schedule('voice-call-dispatch', '* * * * *', $cron$select public.dispatch_voice_calls();$cron$);
