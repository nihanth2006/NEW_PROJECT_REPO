-- =============================================================================
-- PicklePro Phase 1 · 02 · Manufacturer registration, documents & verification
-- Statuses: DRAFT → PENDING → UNDER_REVIEW → APPROVED | REJECTED | RESUBMISSION_REQUIRED
--           (+ SUSPENDED for approved accounts). Additive and idempotent.
-- =============================================================================

create table if not exists public.manufacturer_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  business_email text not null default '',
  mobile_number text not null default '',
  email_verified boolean not null default false,
  mobile_verified boolean not null default false,
  terms_accepted boolean not null default false,
  terms_accepted_at timestamptz,

  company_name text not null default '',
  business_type text not null default 'Sole Proprietorship'
    check (business_type in ('Individual', 'Sole Proprietorship', 'Partnership', 'LLP', 'Private Limited Company', 'Other')),
  business_reg_number text not null default '',
  gstin text not null default '',
  pan_number text not null default '',
  year_of_establishment integer check (year_of_establishment is null or year_of_establishment between 1800 and 2200),
  business_address text not null default '',
  state text not null default '',
  district text not null default '',
  city text not null default '',
  pin_code text not null default '',
  manufacturing_unit_address text not null default '',
  contact_person_name text not null default '',
  designation text not null default '',
  alternate_mobile text not null default '',

  pickle_types text[] not null default '{}',
  production_capacity text not null default '',
  fssai_number text not null default '',
  fssai_expiry_date text not null default '',
  packaging_types text[] not null default '{}',
  shelf_life_standards text not null default '',
  raw_material_sources text not null default '',
  hygiene_certifications text not null default '',

  current_step integer not null default 1 check (current_step between 1 and 4),
  status text not null default 'DRAFT'
    check (status in ('DRAFT', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'SUSPENDED')),
  rejection_reason text not null default '',
  requested_docs_note text not null default '',
  admin_notes text not null default '',
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  suspended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists manufacturer_profiles_status_idx
  on public.manufacturer_profiles (status, submitted_at desc);

create table if not exists public.manufacturer_bank_details (
  manufacturer_id uuid primary key references public.manufacturer_profiles (id) on delete cascade,
  account_holder_name text not null default '',
  bank_name text not null default '',
  account_number text not null default '',
  ifsc_code text not null default '' check (ifsc_code = '' or ifsc_code ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  branch_name text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.manufacturer_documents (
  id uuid primary key default gen_random_uuid(),
  manufacturer_id uuid not null references public.manufacturer_profiles (id) on delete cascade,
  doc_type text not null
    check (doc_type in ('fssai_certificate', 'business_registration', 'gst_certificate', 'pan_card',
                        'owner_id_proof', 'factory_photo', 'product_image', 'bank_proof')),
  file_name text not null,
  mime_type text not null
    check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/octet-stream')),
  file_size_bytes bigint not null check (file_size_bytes > 0 and file_size_bytes <= 10485760),
  storage_bucket text not null default 'manufacturer-documents' check (storage_bucket = 'manufacturer-documents'),
  storage_path text not null unique,
  verification_status text not null default 'Uploaded'
    check (verification_status in ('Uploaded', 'Verified', 'Needs Resubmission')),
  admin_note text not null default '',
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  superseded_at timestamptz,
  uploaded_at timestamptz not null default now()
);

create index if not exists manufacturer_documents_owner_idx
  on public.manufacturer_documents (manufacturer_id, doc_type) where superseded_at is null;

create table if not exists public.manufacturer_audit_logs (
  id uuid primary key default gen_random_uuid(),
  manufacturer_id uuid not null references public.manufacturer_profiles (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_role text not null default 'manufacturer' check (actor_role in ('manufacturer', 'admin', 'system')),
  actor_name text not null default '',
  action text not null,
  from_status text,
  to_status text,
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists manufacturer_audit_logs_owner_idx
  on public.manufacturer_audit_logs (manufacturer_id, created_at desc);

alter table public.manufacturer_profiles enable row level security;
alter table public.manufacturer_bank_details enable row level security;
alter table public.manufacturer_documents enable row level security;
alter table public.manufacturer_audit_logs enable row level security;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create or replace function public.manufacturer_application_editable(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.manufacturer_profiles p
    where p.id = p_user_id and p.status in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED')
  );
$$;

create or replace function public.is_approved_manufacturer()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_role('manufacturer') and exists (
    select 1 from public.manufacturer_profiles p
    where p.id = (select auth.uid()) and p.status = 'APPROVED'
  );
$$;

create or replace function public.new_actor_display_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    nullif((select c.full_name from public.customer_profiles c where c.id = p_user_id), ''),
    (select u.email from auth.users u where u.id = p_user_id),
    'Unknown'
  );
$$;

-- -----------------------------------------------------------------------------
-- Guard: applicants edit only their own draft data; verification columns are
-- server-owned; KYC fields lock while under review / approved.
-- -----------------------------------------------------------------------------
create or replace function public.new_guard_manufacturer_profiles()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    new.updated_at := now();
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.id is distinct from (select auth.uid()) then
      raise exception 'You can only create your own manufacturer application' using errcode = '42501';
    end if;
    if public.is_admin() then
      raise exception 'Administrator accounts cannot register as manufacturers' using errcode = '42501';
    end if;
    new.status := 'DRAFT';
    new.rejection_reason := '';
    new.requested_docs_note := '';
    new.admin_notes := '';
    new.submitted_at := null;
    new.reviewed_at := null;
    new.reviewed_by := null;
    new.approved_at := null;
    new.suspended_at := null;
    new.created_at := now();
  else
    if new.status is distinct from old.status
       or new.rejection_reason is distinct from old.rejection_reason
       or new.requested_docs_note is distinct from old.requested_docs_note
       or new.admin_notes is distinct from old.admin_notes
       or new.submitted_at is distinct from old.submitted_at
       or new.reviewed_at is distinct from old.reviewed_at
       or new.reviewed_by is distinct from old.reviewed_by
       or new.approved_at is distinct from old.approved_at
       or new.suspended_at is distinct from old.suspended_at then
      raise exception 'Verification status fields can only be changed by PicklePro administrators' using errcode = '42501';
    end if;

    if old.status not in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED') and (
         new.company_name is distinct from old.company_name
      or new.business_type is distinct from old.business_type
      or new.business_reg_number is distinct from old.business_reg_number
      or new.gstin is distinct from old.gstin
      or new.pan_number is distinct from old.pan_number
      or new.fssai_number is distinct from old.fssai_number
      or new.fssai_expiry_date is distinct from old.fssai_expiry_date
      or new.business_address is distinct from old.business_address
      or new.manufacturing_unit_address is distinct from old.manufacturing_unit_address
    ) then
      raise exception 'Verified business details are locked while the application is % ', old.status
        using errcode = '42501';
    end if;

    new.id := old.id;
    new.created_at := old.created_at;
  end if;

  new.email_verified := public.new_my_email_confirmed();
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists new_guard_manufacturer_profiles on public.manufacturer_profiles;
create trigger new_guard_manufacturer_profiles
  before insert or update on public.manufacturer_profiles
  for each row execute function public.new_guard_manufacturer_profiles();

create or replace function public.new_guard_manufacturer_bank_details()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.manufacturer_id is distinct from (select auth.uid()) then
      raise exception 'You can only manage your own bank details' using errcode = '42501';
    end if;
    if not public.manufacturer_application_editable(new.manufacturer_id) then
      raise exception 'Bank details are locked while the application is under review or approved' using errcode = '42501';
    end if;
  end if;
  new.ifsc_code := upper(coalesce(new.ifsc_code, ''));
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists new_guard_manufacturer_bank_details on public.manufacturer_bank_details;
create trigger new_guard_manufacturer_bank_details
  before insert or update on public.manufacturer_bank_details
  for each row execute function public.new_guard_manufacturer_bank_details();

-- Self-scoped: only answers for objects inside the caller's own folder.
create or replace function public.new_my_storage_object_exists(p_bucket text, p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
     and p_path like ((select auth.uid())::text || '/%')
     and exists (select 1 from storage.objects o where o.bucket_id = p_bucket and o.name = p_path);
$$;

-- Self-scoped: whether the caller has confirmed their email.
create or replace function public.new_my_email_confirmed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.new_auth_email_confirmed((select auth.uid()));
$$;

create or replace function public.new_guard_manufacturer_documents()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.manufacturer_id is distinct from (select auth.uid()) then
      raise exception 'You can only upload documents for your own application' using errcode = '42501';
    end if;
    if not public.manufacturer_application_editable(new.manufacturer_id) then
      raise exception 'Documents can only be added while the application is a draft or needs correction' using errcode = '42501';
    end if;
    if new.storage_path not like (new.manufacturer_id::text || '/%') then
      raise exception 'Document path must be inside your own storage folder' using errcode = '42501';
    end if;
    if not public.new_my_storage_object_exists('manufacturer-documents', new.storage_path) then
      raise exception 'Uploaded file was not found in secure storage' using errcode = 'P0002';
    end if;
    new.storage_bucket := 'manufacturer-documents';
    new.verification_status := 'Uploaded';
    new.admin_note := '';
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.superseded_at := null;
    new.uploaded_at := now();
    return new;
  end if;

  raise exception 'Documents cannot be modified directly' using errcode = '42501';
end;
$$;

drop trigger if exists new_guard_manufacturer_documents on public.manufacturer_documents;
create trigger new_guard_manufacturer_documents
  before insert or update on public.manufacturer_documents
  for each row execute function public.new_guard_manufacturer_documents();

-- A replacement upload supersedes the previous file of the same type (history kept).
create or replace function public.new_after_manufacturer_document_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.doc_type <> 'product_image' then
    update public.manufacturer_documents
       set superseded_at = now()
     where manufacturer_id = new.manufacturer_id
       and doc_type = new.doc_type
       and id <> new.id
       and superseded_at is null;
  end if;

  insert into public.manufacturer_audit_logs (manufacturer_id, actor_user_id, actor_role, actor_name, action, note)
  values (new.manufacturer_id, new.manufacturer_id, 'manufacturer',
          public.new_actor_display_name(new.manufacturer_id),
          'Uploaded document: ' || replace(new.doc_type, '_', ' '), new.file_name);
  return new;
end;
$$;

drop trigger if exists new_after_manufacturer_document_insert on public.manufacturer_documents;
create trigger new_after_manufacturer_document_insert
  after insert on public.manufacturer_documents
  for each row execute function public.new_after_manufacturer_document_insert();

-- Email confirmation in Supabase Auth flips the application's email_verified flag.
create or replace function public.new_sync_manufacturer_email_verified()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email_confirmed_at is not null and old.email_confirmed_at is null then
    update public.manufacturer_profiles set email_verified = true where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists new_on_auth_user_email_confirmed_mfg on auth.users;
create trigger new_on_auth_user_email_confirmed_mfg
  after update of email_confirmed_at on auth.users
  for each row execute function public.new_sync_manufacturer_email_verified();

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
drop policy if exists "new_mfg_profiles_select" on public.manufacturer_profiles;
create policy "new_mfg_profiles_select" on public.manufacturer_profiles
  for select to authenticated
  using (id = (select auth.uid()) or public.is_admin());

drop policy if exists "new_mfg_profiles_insert_own" on public.manufacturer_profiles;
create policy "new_mfg_profiles_insert_own" on public.manufacturer_profiles
  for insert to authenticated
  with check (id = (select auth.uid()));

drop policy if exists "new_mfg_profiles_update_own" on public.manufacturer_profiles;
create policy "new_mfg_profiles_update_own" on public.manufacturer_profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists "new_mfg_bank_select" on public.manufacturer_bank_details;
create policy "new_mfg_bank_select" on public.manufacturer_bank_details
  for select to authenticated
  using (manufacturer_id = (select auth.uid()) or public.is_admin());

drop policy if exists "new_mfg_bank_insert_own" on public.manufacturer_bank_details;
create policy "new_mfg_bank_insert_own" on public.manufacturer_bank_details
  for insert to authenticated
  with check (manufacturer_id = (select auth.uid()));

drop policy if exists "new_mfg_bank_update_own" on public.manufacturer_bank_details;
create policy "new_mfg_bank_update_own" on public.manufacturer_bank_details
  for update to authenticated
  using (manufacturer_id = (select auth.uid()))
  with check (manufacturer_id = (select auth.uid()));

drop policy if exists "new_mfg_docs_select" on public.manufacturer_documents;
create policy "new_mfg_docs_select" on public.manufacturer_documents
  for select to authenticated
  using (manufacturer_id = (select auth.uid()) or public.is_admin());

drop policy if exists "new_mfg_docs_insert_own" on public.manufacturer_documents;
create policy "new_mfg_docs_insert_own" on public.manufacturer_documents
  for insert to authenticated
  with check (manufacturer_id = (select auth.uid()));

drop policy if exists "new_mfg_audit_select" on public.manufacturer_audit_logs;
create policy "new_mfg_audit_select" on public.manufacturer_audit_logs
  for select to authenticated
  using (manufacturer_id = (select auth.uid()) or public.is_admin());

revoke all on public.manufacturer_profiles, public.manufacturer_bank_details,
              public.manufacturer_documents, public.manufacturer_audit_logs from anon;
revoke delete, truncate on public.manufacturer_profiles, public.manufacturer_bank_details,
                           public.manufacturer_documents from authenticated;
revoke update on public.manufacturer_documents from authenticated;
revoke insert, update, delete, truncate on public.manufacturer_audit_logs from authenticated;

-- -----------------------------------------------------------------------------
-- RPC: applicant becomes a manufacturer (role only; approval is separate)
-- -----------------------------------------------------------------------------
create or replace function public.register_manufacturer_role()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  if public.is_admin() then
    raise exception 'Administrator accounts cannot register as manufacturers' using errcode = '42501';
  end if;
  if not exists (select 1 from public.manufacturer_profiles where id = v_uid) then
    raise exception 'Create your manufacturer application first' using errcode = 'P0002';
  end if;
  perform public.new_grant_role(v_uid, 'manufacturer', v_uid);
  perform public.new_revoke_role(v_uid, 'customer', v_uid);
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: applicant submits / resubmits the application
-- -----------------------------------------------------------------------------
create or replace function public.submit_manufacturer_application(p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.manufacturer_profiles;
  v_missing text[];
  v_admin record;
  v_from text;
begin
  if v_uid is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;

  select * into v_row from public.manufacturer_profiles where id = v_uid for update;
  if not found then
    raise exception 'Manufacturer application not found' using errcode = 'P0002';
  end if;
  if v_row.status not in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED') then
    raise exception 'Application cannot be submitted while %', v_row.status using errcode = '22023';
  end if;
  if not v_row.terms_accepted then
    raise exception 'Accept the PicklePro terms before submitting' using errcode = '22023';
  end if;
  if coalesce(trim(v_row.company_name), '') = '' or coalesce(trim(v_row.fssai_number), '') = '' then
    raise exception 'Company name and FSSAI licence number are required' using errcode = '22023';
  end if;

  v_from := v_row.status;

  select array_agg(req) into v_missing
  from unnest(array['fssai_certificate', 'business_registration', 'pan_card', 'owner_id_proof']) as req
  where not exists (
    select 1 from public.manufacturer_documents d
    where d.manufacturer_id = v_uid and d.doc_type = req and d.superseded_at is null
      and d.verification_status <> 'Needs Resubmission'
  );
  if v_missing is not null then
    raise exception 'Upload required document(s): %', array_to_string(v_missing, ', ') using errcode = '22023';
  end if;

  update public.manufacturer_profiles
     set status = 'PENDING',
         submitted_at = now(),
         current_step = 4,
         rejection_reason = '',
         requested_docs_note = ''
   where id = v_uid
  returning * into v_row;

  perform public.new_grant_role(v_uid, 'manufacturer', v_uid);
  perform public.new_revoke_role(v_uid, 'customer', v_uid);

  insert into public.manufacturer_audit_logs (manufacturer_id, actor_user_id, actor_role, actor_name, action, from_status, to_status, note)
  values (v_uid, v_uid, 'manufacturer', public.new_actor_display_name(v_uid),
          case when v_from in ('REJECTED', 'RESUBMISSION_REQUIRED')
               then 'Resubmitted application after corrections'
               else 'Submitted manufacturer application for verification' end,
          v_from,
          'PENDING', coalesce(p_note, ''));

  for v_admin in
    select distinct r.user_id from public.platform_user_roles r
    where r.role_id in ('verification_admin', 'super_admin') and r.revoked_at is null
  loop
    perform public.new_notify_user(v_admin.user_id, 'manufacturer', 'New manufacturer application',
      coalesce(nullif(v_row.company_name, ''), v_row.full_name) || ' submitted documents for verification.',
      'document-text-outline', '/manufacturer/admin-approvals');
  end loop;

  return to_jsonb(v_row);
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: admin decision on an application (atomic, validated, audited, notified)
-- -----------------------------------------------------------------------------
create or replace function public.admin_review_manufacturer_application(
  p_manufacturer_id uuid,
  p_action text,
  p_note text default '',
  p_admin_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := (select auth.uid());
  v_row public.manufacturer_profiles;
  v_from text;
  v_to text;
  v_note text := trim(coalesce(p_note, ''));
  v_action_label text;
  v_title text;
  v_body text;
  v_icon text;
begin
  if v_admin is null or not public.is_admin() then
    raise exception 'Only PicklePro administrators can review manufacturer applications' using errcode = '42501';
  end if;
  if p_manufacturer_id = v_admin then
    raise exception 'Administrators cannot review their own application' using errcode = '42501';
  end if;

  select * into v_row from public.manufacturer_profiles where id = p_manufacturer_id for update;
  if not found then
    raise exception 'Manufacturer application not found' using errcode = 'P0002';
  end if;
  v_from := v_row.status;

  if p_action = 'start_review' and v_from = 'PENDING' then
    v_to := 'UNDER_REVIEW'; v_action_label := 'Marked application Under Review';
  elsif p_action = 'approve' and v_from in ('PENDING', 'UNDER_REVIEW') then
    v_to := 'APPROVED'; v_action_label := 'Approved manufacturer application';
    if exists (select 1 from public.manufacturer_documents d
               where d.manufacturer_id = p_manufacturer_id and d.superseded_at is null
                 and d.verification_status = 'Needs Resubmission') then
      raise exception 'Resolve documents marked Needs Resubmission before approving' using errcode = '22023';
    end if;
  elsif p_action = 'reject' and v_from in ('PENDING', 'UNDER_REVIEW') then
    v_to := 'REJECTED'; v_action_label := 'Rejected manufacturer application';
  elsif p_action = 'request_docs' and v_from in ('PENDING', 'UNDER_REVIEW') then
    v_to := 'RESUBMISSION_REQUIRED'; v_action_label := 'Requested document corrections';
  elsif p_action = 'suspend' and v_from = 'APPROVED' then
    v_to := 'SUSPENDED'; v_action_label := 'Suspended manufacturer account';
  elsif p_action = 'reactivate' and v_from = 'SUSPENDED' then
    v_to := 'APPROVED'; v_action_label := 'Reactivated manufacturer account';
  else
    raise exception 'Cannot % a manufacturer application with status %', replace(p_action, '_', ' '), v_from
      using errcode = '22023';
  end if;

  if p_action in ('reject', 'request_docs', 'suspend') and v_note = '' then
    raise exception 'A clear reason is required for this action' using errcode = '22023';
  end if;

  update public.manufacturer_profiles
     set status = v_to,
         reviewed_at = now(),
         reviewed_by = v_admin,
         admin_notes = coalesce(trim(p_admin_notes), admin_notes),
         approved_at = case when v_to = 'APPROVED' then now() else approved_at end,
         suspended_at = case when v_to = 'SUSPENDED' then now() when p_action = 'reactivate' then null else suspended_at end,
         rejection_reason = case when v_to in ('REJECTED', 'SUSPENDED') then v_note
                                 when v_to = 'APPROVED' then '' else rejection_reason end,
         requested_docs_note = case when v_to = 'RESUBMISSION_REQUIRED' then v_note
                                    when v_to = 'APPROVED' then '' else requested_docs_note end
   where id = p_manufacturer_id
  returning * into v_row;

  if v_to = 'APPROVED' then
    perform public.new_grant_role(p_manufacturer_id, 'manufacturer', v_admin);
  end if;

  insert into public.manufacturer_audit_logs (manufacturer_id, actor_user_id, actor_role, actor_name, action, from_status, to_status, note)
  values (p_manufacturer_id, v_admin, 'admin', public.new_actor_display_name(v_admin), v_action_label, v_from, v_to, v_note);

  if v_to = 'APPROVED' then
    v_title := case when p_action = 'reactivate' then 'Manufacturer Account Reactivated' else 'Manufacturer Application Approved!' end;
    v_body := 'Your plant workspace is verified. Operational modules are now enabled.';
    v_icon := 'checkmark-circle-outline';
  elsif v_to = 'REJECTED' then
    v_title := 'Application Needs Correction';
    v_body := 'Your manufacturer application was rejected: ' || v_note;
    v_icon := 'alert-circle-outline';
  elsif v_to = 'RESUBMISSION_REQUIRED' then
    v_title := 'Additional Documents Requested';
    v_body := 'Please correct and resubmit: ' || v_note;
    v_icon := 'document-attach-outline';
  elsif v_to = 'SUSPENDED' then
    v_title := 'Manufacturer Account Suspended';
    v_body := 'Your account access has been suspended: ' || v_note;
    v_icon := 'ban-outline';
  else
    v_title := 'Manufacturer Application Update';
    v_body := 'Your application is now under review.';
    v_icon := 'shield-checkmark-outline';
  end if;
  perform public.new_notify_user(p_manufacturer_id, 'manufacturer', v_title, v_body, v_icon, '/manufacturer/onboarding-status');

  return to_jsonb(v_row);
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: admin marks an individual document Verified / Needs Resubmission
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_manufacturer_document_status(
  p_document_id uuid,
  p_status text,
  p_note text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin uuid := (select auth.uid());
  v_doc public.manufacturer_documents;
begin
  if v_admin is null or not public.is_admin() then
    raise exception 'Only PicklePro administrators can review documents' using errcode = '42501';
  end if;
  if p_status not in ('Uploaded', 'Verified', 'Needs Resubmission') then
    raise exception 'Invalid document status %', p_status using errcode = '22023';
  end if;
  if p_status = 'Needs Resubmission' and trim(coalesce(p_note, '')) = '' then
    raise exception 'Explain what must be corrected' using errcode = '22023';
  end if;

  update public.manufacturer_documents
     set verification_status = p_status,
         admin_note = trim(coalesce(p_note, '')),
         reviewed_by = v_admin,
         reviewed_at = now()
   where id = p_document_id and superseded_at is null
  returning * into v_doc;
  if not found then
    raise exception 'Document not found' using errcode = 'P0002';
  end if;
  if v_doc.manufacturer_id = v_admin then
    raise exception 'Administrators cannot review their own documents' using errcode = '42501';
  end if;

  insert into public.manufacturer_audit_logs (manufacturer_id, actor_user_id, actor_role, actor_name, action, note)
  values (v_doc.manufacturer_id, v_admin, 'admin', public.new_actor_display_name(v_admin),
          'Marked ' || replace(v_doc.doc_type, '_', ' ') || ' as ' || p_status, trim(coalesce(p_note, '')));

  perform public.new_notify_user(v_doc.manufacturer_id, 'manufacturer', 'Document ' || p_status,
    'Your document (' || replace(v_doc.doc_type, '_', ' ') || ') was marked ' || p_status
      || case when trim(coalesce(p_note, '')) <> '' then '. Note: ' || trim(p_note) else '' end,
    case when p_status = 'Verified' then 'checkmark-circle-outline' else 'alert-circle-outline' end,
    '/manufacturer/onboarding-status');

  return to_jsonb(v_doc);
end;
$$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke execute on function public.manufacturer_application_editable(uuid) from public, anon;
grant execute on function public.manufacturer_application_editable(uuid) to authenticated;
revoke execute on function public.is_approved_manufacturer() from public, anon;
grant execute on function public.is_approved_manufacturer() to authenticated;
revoke execute on function public.new_actor_display_name(uuid) from public, anon, authenticated;
revoke execute on function public.new_my_storage_object_exists(text, text) from public, anon;
grant execute on function public.new_my_storage_object_exists(text, text) to authenticated;
revoke execute on function public.new_my_email_confirmed() from public, anon;
grant execute on function public.new_my_email_confirmed() to authenticated;
revoke execute on function public.new_after_manufacturer_document_insert() from public, anon, authenticated;
revoke execute on function public.new_sync_manufacturer_email_verified() from public, anon, authenticated;

revoke execute on function public.register_manufacturer_role() from public, anon;
grant execute on function public.register_manufacturer_role() to authenticated;
revoke execute on function public.submit_manufacturer_application(text) from public, anon;
grant execute on function public.submit_manufacturer_application(text) to authenticated;
revoke execute on function public.admin_review_manufacturer_application(uuid, text, text, text) from public, anon;
grant execute on function public.admin_review_manufacturer_application(uuid, text, text, text) to authenticated;
revoke execute on function public.admin_set_manufacturer_document_status(uuid, text, text) from public, anon;
grant execute on function public.admin_set_manufacturer_document_status(uuid, text, text) to authenticated;
