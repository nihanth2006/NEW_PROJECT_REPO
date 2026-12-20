-- PicklePro supplier ingredient photos: create the bucket the app already uploads to.
-- APPLIED LIVE to evinazsokefuaxxgrmob after explicit approval (bucket 9 total, storage policies 18 -> 21).
--
-- Context: services/newSupplierHubService.ts -> lib/supabaseStorage.ts uploadFpoMarketplaceMedia()
-- uploads ingredient photos ('product-photos') to bucket 'fpo-marketplace-media' and reads them via
-- public URLs. The bucket did not exist in the live project, so every photo upload failed.
--
-- Rules:
--   * Object path is <supplier uid>/product-photos/<file>. Only that supplier (approved) can write it.
--   * Only approved suppliers can write; admins can delete (moderation).
--   * Photos are product images shown to approved manufacturers in the marketplace, so the bucket is public
--     read (the app uses public URLs). No quality documents or private files are stored in this bucket.
--   * Strict type and size limits enforced by Storage itself (JPEG/PNG/WEBP, 10 MB).
--
-- Rollback: drop the four policies below and delete the bucket row only if it holds no objects.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fpo-marketplace-media', 'fpo-marketplace-media', true, 10485760,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists new_fpo_media_insert_own on storage.objects;
create policy new_fpo_media_insert_own on storage.objects for insert to authenticated
  with check (
    bucket_id = 'fpo-marketplace-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (storage.foldername(name))[2] = 'product-photos'
    and (select public.is_approved_supplier())
  );

drop policy if exists new_fpo_media_select on storage.objects;
create policy new_fpo_media_select on storage.objects for select to authenticated
  using (bucket_id = 'fpo-marketplace-media');

drop policy if exists new_fpo_media_delete_own_or_admin on storage.objects;
create policy new_fpo_media_delete_own_or_admin on storage.objects for delete to authenticated
  using (
    bucket_id = 'fpo-marketplace-media'
    and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin()))
  );
