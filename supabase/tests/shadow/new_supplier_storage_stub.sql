-- SHADOW ONLY: minimal Storage schema stand-in (buckets, objects, foldername) for policy tests.
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key, name text, public boolean not null default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id), name text, owner uuid
);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$
  select (string_to_array($1, '/'))[1 : greatest(coalesce(array_length(string_to_array($1, '/'), 1), 1) - 1, 0)]
$$;
grant usage on schema storage to authenticated, anon, service_role;
grant select, insert, update, delete on storage.objects to authenticated;
grant select on storage.buckets to authenticated, anon;
