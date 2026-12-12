-- The team's own email templates: designs saved from the builder, and
-- emails made elsewhere (Sender, Mailchimp, by hand) uploaded as HTML.
--
-- Separate from `templates`, which holds the plain-text bodies used by
-- sequences and has no place for a block document. A saved email template is
-- the same jsonb document `broadcasts.design` holds, so applying one is a
-- copy and nothing has to be converted.
create table if not exists email_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  description text not null default '',
  subject text not null default '',
  design jsonb not null check (jsonb_typeof(design) = 'object'),
  -- 'saved' from the builder, 'imported' from an uploaded file. Shown as a
  -- label in the gallery; nothing behaves differently because of it.
  source text not null default 'saved' check (source in ('saved', 'imported')),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists email_templates_created_idx on email_templates (created_at desc);

drop trigger if exists email_templates_updated_at on email_templates;
create trigger email_templates_updated_at
  before update on email_templates
  for each row execute function set_updated_at();

alter table email_templates enable row level security;

drop policy if exists "signed-in users read email templates" on email_templates;
create policy "signed-in users read email templates"
  on email_templates for select to authenticated using (true);

drop policy if exists "marketing writes email templates" on email_templates;
create policy "marketing writes email templates"
  on email_templates for all to authenticated
  using (can_write()) with check (can_write());
