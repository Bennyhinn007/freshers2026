-- =============================================================================
-- Participant photos (Supabase Storage)
-- Public read (photos are shown on the ballot); only admins may write.
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('participant-photos', 'participant-photos', true, 2097152,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "participant photos: admin select" on storage.objects;
drop policy if exists "participant photos: admin insert" on storage.objects;
drop policy if exists "participant photos: admin update" on storage.objects;
drop policy if exists "participant photos: admin delete" on storage.objects;

create policy "participant photos: admin select" on storage.objects
  for select to authenticated
  using (bucket_id = 'participant-photos' and (select public.is_admin()));

create policy "participant photos: admin insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'participant-photos' and (select public.is_admin()));

create policy "participant photos: admin update" on storage.objects
  for update to authenticated
  using (bucket_id = 'participant-photos' and (select public.is_admin()))
  with check (bucket_id = 'participant-photos' and (select public.is_admin()));

create policy "participant photos: admin delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'participant-photos' and (select public.is_admin()));
