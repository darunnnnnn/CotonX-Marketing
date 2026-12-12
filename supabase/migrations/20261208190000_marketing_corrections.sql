/* Staff corrections, with an audit trail (requirements §6: "Use AI to
 * suggest categories, but allow authorised staff to correct them. Keep an
 * audit trail of manual changes and who made them.")
 *
 * Three rules, enforced in the database so that no script can break them:
 *
 *   1. A correction goes through marketing_correct_buyer(), which writes the
 *      old value, the new value, who and when into marketing_buyer_changes.
 *      The browser has no UPDATE on marketing_buyers at all.
 *
 *   2. A corrected field is locked. The extraction upserts every field on
 *      every run, so without this a person's fix would be silently undone by
 *      the next mailbox scan. The trigger below restores locked fields on
 *      any update that is not itself a correction.
 *
 *   3. An opt-out is one-way for machines. Once opted_out is true, only a
 *      person can set it back to false. A later model run reading an older
 *      thread must not make someone who asked to be left alone contactable.
 */

alter table marketing_buyers
  add column if not exists locked_fields text[] not null default '{}';

create table if not exists marketing_buyer_changes (
  id          uuid primary key default gen_random_uuid(),
  buyer_id    uuid not null references marketing_buyers (id) on delete cascade,
  field       text not null,
  old_value   jsonb,
  new_value   jsonb,
  note        text,
  changed_by  text,
  changed_by_id uuid,
  changed_at  timestamptz not null default now()
);

create index if not exists marketing_buyer_changes_buyer_idx
  on marketing_buyer_changes (buyer_id, changed_at desc);

alter table marketing_buyer_changes enable row level security;
drop policy if exists marketing_buyer_changes_read on marketing_buyer_changes;
create policy marketing_buyer_changes_read on marketing_buyer_changes
  for select to authenticated using (true);
revoke all on marketing_buyer_changes from anon, public;
grant select on marketing_buyer_changes to authenticated;

/* ------------------------------------------------------------- guard -- */

create or replace function marketing_buyers_guard() returns trigger
language plpgsql as $$
declare
  f text;
begin
  if coalesce(current_setting('marketing.correction', true), '') = 'on' then
    return new;
  end if;

  -- Rule 2: a field a person corrected keeps the person's value.
  foreach f in array old.locked_fields loop
    new := jsonb_populate_record(new, jsonb_build_object(f, to_jsonb(old) -> f));
  end loop;
  new.locked_fields := old.locked_fields;

  -- Rule 3: machines may set an opt-out, never clear one.
  if old.opted_out and not coalesce(new.opted_out, false) then
    new.opted_out := true;
    new.opt_out_evidence := old.opt_out_evidence;
  end if;

  return new;
end;
$$;

drop trigger if exists marketing_buyers_guard on marketing_buyers;
create trigger marketing_buyers_guard
  before update on marketing_buyers
  for each row execute function marketing_buyers_guard();

/* -------------------------------------------------------- correction -- */

create or replace function marketing_correct_buyer(p_buyer uuid, p_changes jsonb, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  allowed constant text[] := array[
    'stage', 'stage_reason', 'next_action', 'next_action_owner', 'follow_up_at',
    'merchandiser', 'full_name', 'designation', 'department', 'phone', 'whatsapp',
    'opted_out', 'opt_out_evidence', 'is_buyer', 'not_buyer_reason'
  ];
  who_id   uuid := auth.uid();
  who      text := coalesce(auth.jwt() ->> 'email', 'unknown');
  before   jsonb;
  keys     text[];
  k        text;
  sets     text;
  changed  int := 0;
begin
  if who_id is null then
    raise exception 'Sign in to correct a buyer.' using errcode = '42501';
  end if;

  select array_agg(key) into keys from jsonb_object_keys(p_changes) key;
  if keys is null then
    return jsonb_build_object('changed', 0);
  end if;

  foreach k in array keys loop
    if not k = any (allowed) then
      raise exception 'The field "%" cannot be corrected here.', k using errcode = '22023';
    end if;
  end loop;

  select to_jsonb(b) into before from marketing_buyers b where id = p_buyer for update;
  if before is null then
    raise exception 'No buyer with id %.', p_buyer using errcode = 'P0002';
  end if;

  -- Only keys whose value actually changes are written and logged.
  select array_agg(key) into keys
    from jsonb_each(p_changes) c(key, value)
   where (before -> key) is distinct from value
     and not (value = 'null'::jsonb and (before -> key) is null);

  if keys is null then
    return jsonb_build_object('changed', 0);
  end if;

  select string_agg(format('%I = r.%I', key, key), ', ') into sets from unnest(keys) key;

  perform set_config('marketing.correction', 'on', true);
  execute format(
    'update marketing_buyers b set %s, locked_fields = (select array(select distinct unnest(b.locked_fields || $2))), updated_at = now()
       from jsonb_populate_record(null::marketing_buyers, $1) r
      where b.id = $3', sets)
    using p_changes, keys, p_buyer;
  perform set_config('marketing.correction', 'off', true);

  insert into marketing_buyer_changes (buyer_id, field, old_value, new_value, note, changed_by, changed_by_id)
  select p_buyer, key, before -> key, p_changes -> key, p_note, who, who_id
    from unnest(keys) key;
  get diagnostics changed = row_count;

  -- An opt-out set by a person is also a standing suppression.
  if (p_changes ->> 'opted_out')::boolean is true then
    insert into marketing_suppressions (email, reason, evidence)
    values (before ->> 'email', 'marked by staff', coalesce(p_changes ->> 'opt_out_evidence', p_note))
    on conflict (email) do nothing;
  end if;

  return jsonb_build_object('changed', changed);
end;
$$;

revoke all on function marketing_correct_buyer(uuid, jsonb, text) from anon, public;
grant execute on function marketing_correct_buyer(uuid, jsonb, text) to authenticated;
