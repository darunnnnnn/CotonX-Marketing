-- Pictures for designed emails.
--
-- Public, because an email is opened by people who are not signed in to
-- anything: a buyer's mail client fetches each image by URL, anonymously,
-- possibly years after the send. A signed URL would expire and leave the
-- email full of broken images. Nothing private belongs in this bucket, and
-- the upload control says so.
--
-- Raster formats only. SVG is left out deliberately: most mail clients
-- refuse to show it, and an SVG served from a public bucket on our domain
-- can carry script.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'email-assets',
  'email-assets',
  true,
  5242880,
  array['image/png', 'image/jpeg', 'image/gif', 'image/webp']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Anyone signed in to the marketing app can add pictures. Nobody can
-- overwrite or delete one through the API: an image already sent in an email
-- has to stay at its URL, or every copy of that email breaks.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'signed-in users upload email images'
  ) then
    create policy "signed-in users upload email images"
      on storage.objects for insert
      to authenticated
      with check (bucket_id = 'email-assets');
  end if;
end $$;
