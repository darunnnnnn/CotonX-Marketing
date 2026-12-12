-- Settle a company's contested fields by weight of evidence.
--
-- A company is shared by everyone at it, and each contact produces an
-- independent reading. Where those disagree, the right answer is the one the
-- most contacts' own emails support - not the one written last.
--
-- Run after an extraction. Idempotent.

with votes as (
  select b.company_id, e.field, e.value, count(*) as n,
         row_number() over (partition by b.company_id, e.field order by count(*) desc, e.value) as rank
  from marketing_buyer_evidence e
  join marketing_buyers b on b.id = e.buyer_id
  where b.company_id is not null
    and e.field in ('country', 'city', 'company_name', 'company_type', 'website', 'address', 'brand')
    and e.value is not null
  group by b.company_id, e.field, e.value
),
winner as (
  select company_id,
         max(value) filter (where field = 'country'      and rank = 1) as country,
         max(value) filter (where field = 'city'         and rank = 1) as city,
         max(value) filter (where field = 'company_name' and rank = 1) as name,
         max(value) filter (where field = 'company_type' and rank = 1) as company_type,
         max(value) filter (where field = 'website'      and rank = 1) as website,
         max(value) filter (where field = 'address'      and rank = 1) as address,
         max(value) filter (where field = 'brand'        and rank = 1) as brand
  from votes
  group by company_id
)
update marketing_companies c
set country      = coalesce(w.country, c.country),
    city         = coalesce(w.city, c.city),
    name         = coalesce(w.name, c.name),
    company_type = coalesce(w.company_type, c.company_type),
    website      = coalesce(w.website, c.website),
    address      = coalesce(w.address, c.address),
    brand        = coalesce(w.brand, c.brand),
    updated_at   = now()
from winner w
where w.company_id = c.id;
