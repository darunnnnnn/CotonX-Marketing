-- The model's own buyer / not-a-buyer judgement, kept rather than acted on.
--
-- The gate before it removes only provable machines and known vendors, so
-- plenty of suppliers and shops still reach the model. It can say so, and
-- the requirement's rule is that we keep the record either way and never
-- silently drop a contact. Storing the verdict instead of enforcing it means
-- a wrong "no" can be found and argued with, and campaigns can filter on it
-- without the record ever having been lost.

alter table marketing_buyers
  add column if not exists is_buyer         boolean not null default true,
  add column if not exists not_buyer_reason text;

create index if not exists marketing_buyers_is_buyer_idx
  on marketing_buyers (is_buyer) where not is_buyer;
