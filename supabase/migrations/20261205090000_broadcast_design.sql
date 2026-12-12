-- The block document behind a designed email.
--
-- Stored beside `body` rather than replacing it. `body` stays the text/plain
-- part, regenerated from the blocks on every save, so every path that
-- already reads it — the preview, the merge-field coverage check, the
-- text alternative in the sent message, the reports — keeps working on a
-- designed broadcast without knowing this column exists.
--
-- jsonb and not a set of tables: the document is produced whole by the
-- editor, read whole by the renderer, and never queried by its parts. A
-- blocks table would buy nothing and would turn one save into a transaction
-- with deletes in it.
alter table broadcasts
  add column if not exists design jsonb;

comment on column broadcasts.design is
  'The email designer''s block document. Null means this broadcast is a plain-text letter. `body` always holds the text/plain part either way.';

-- A design is an object with a version, or it is absent. A malformed value
-- here would reach the renderer on a send to thirty thousand people.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'broadcasts_design_is_object'
  ) then
    alter table broadcasts add constraint broadcasts_design_is_object
      check (design is null or jsonb_typeof(design) = 'object');
  end if;
end $$;
