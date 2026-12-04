-- One company row per personal-address company.
--
-- A buyer writing from gmail has no domain to key a company on, so promote.ts
-- keys them by the company their signature names. The upsert there is
-- `on conflict (domain)`, which cannot catch these: their domain is null, and
-- one null is never equal to another in SQL, so every run inserted instead of
-- merging. That produced 360 separate company rows all called
-- "Huda Enterprises" and 6,534 duplicates in all.
--
-- Partial, so it constrains only the rows with no domain; the ones with a
-- domain are already unique on that.
create unique index if not exists companies_personal_name_uniq
  on companies (lower(trim(name)))
  where domain is null;
