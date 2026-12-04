-- A company may exist before its country is known.
--
-- Discovery finds buyers in old mail, and roughly a quarter of them never say
-- where they are. The original NOT NULL forced a choice between dropping those
-- buyers and inventing a country for them. Both are worse than recording that
-- we do not know: an invented country silently mis-times a campaign, because
-- country is what picks the send window.
--
-- The guard moves to the point where it actually matters. Nothing may be
-- queued to a company whose country is unknown.

alter table companies alter column country_code drop not null;
alter table companies alter column country drop not null;

comment on column companies.country_code is
  'ISO-3166 alpha-2, or null when the correspondence never revealed it. Null blocks campaign scheduling rather than defaulting to a time zone.';

-- Reads better than "country_code is not null" scattered through the app, and
-- gives the campaign engine one place to ask.
create or replace function company_is_schedulable(company uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.companies
    where id = company and country_code is not null
  );
$$;

comment on function company_is_schedulable is
  'False while a company has no country, because the send window cannot be computed without one.';
