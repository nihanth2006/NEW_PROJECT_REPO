-- =============================================================================
-- PicklePro Phase 1 · 03 · Supplier registration, documents & verification
-- Statuses: DRAFT → PENDING → UNDER_REVIEW → APPROVED | REJECTED | RESUBMISSION_REQUIRED
--           (+ SUSPENDED for approved accounts). Additive and idempotent.
-- Required documents: pan_card, bank_proof, and business_registration for
-- FPOs / cooperatives. gst_certificate, fssai_certificate, id_proof, other optional.
-- =============================================================================

create table if not exists public.supplier_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  org_name text not null default '',
  supplier_type text not null default 'Farmer Producer Organization'
    check (supplier_type in ('Farmer Producer Organization', 'Agricultural Cooperative', 'Individual Farmer')),
  contact_person text not null default '',
  email text not null default '',
  mobile text not null default '',
  aadhaar_last4 text not null default '' check (aadhaar_last4 = '' or aadhaar_last4 ~ '^[0-9]{4}$'),
  aadhaar_verified boolean not null default false,
  account_holder_name text not null default '',
  bank_name text not null default '',
  account_number text not null default '',
  ifsc_code text not null default '' check (ifsc_code = '' or ifsc_code ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  branch_name text not null default '',
  city text not null default '',
  district text not null default '',
  state text not null default '',
  pin_code text not null default '',
  gstin text not null default '',
  pan_number text not null default '',
  fssai_or_reg_no text not null default '',
  description text not null default '',

  verification_status text not null default 'DRAFT'
    check (verification_status in ('DRAFT', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'RESUBMISSION_REQUIRED', 'SUSPENDED')),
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

create index if not exists supplier_profiles_status_idx
  on public.supplier_profiles (verification_status, submitted_at desc);

create table if not exists public.supplier_documents (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.supplier_profiles (id) on delete cascade,
  doc_type text not null
    check (doc_type in ('gst_certificate', 'pan_card', 'business_registration', 'fssai_certificate',
                        'bank_proof', 'id_proof', 'other')),
  file_name text not null,
  mime_type text not null
    check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/octet-stream')),
  file_size_bytes bigint not null check (file_size_bytes > 0 and file_size_bytes <= 10485760),
  storage_bucket text not null default 'supplier-documents' check (storage_bucket = 'supplier-documents'),
  storage_path text not null unique,
  verification_status text not null default 'Uploaded'
    check (verification_status in ('Uploaded', 'Verified', 'Needs Resubmission')),
  admin_note text not null default '',
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_at timestamptz,
  superseded_at timestamptz,
  uploaded_at timestamptz not null default now()
);

create index if not exists supplier_documents_owner_idx
  on public.supplier_documents (supplier_id, doc_type) where superseded_at is null;

create table if not exists public.supplier_audit_logs (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.supplier_profiles (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_role text not null default 'supplier' check (actor_role in ('supplier', 'admin', 'system')),
  actor_name text not null default '',
  action text not null,
  from_status text,
  to_status text,
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists supplier_audit_logs_owner_idx
  on public.supplier_audit_logs (supplier_id, created_at desc);

alter table public.supplier_profiles enable row level security;
alter table public.supplier_documents enable row level security;
alter table public.supplier_audit_logs enable row level security;

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
create or replace function public.supplier_application_editable(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.supplier_profiles p
    where p.id = p_user_id and p.verification_status in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED')
  );
$$;

create or replace function public.is_approved_supplier()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_role('supplier') and exists (
    select 1 from public.supplier_profiles p
    where p.id = (select auth.uid()) and p.verification_status = 'APPROVED'
  );
$$;

create or replace function public.new_supplier_missing_documents(p_supplier_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(req order by req), '{}')
  from (
    select unnest(
      case when p.supplier_type = 'Individual Farmer'
           then array['pan_card', 'bank_proof']
           else array['pan_card', 'bank_proof', 'business_registration'] end
    ) as req
    from public.supplier_profiles p where p.id = p_supplier_id
  ) required
  where not exists (
    select 1 from public.supplier_documents d
    where d.supplier_id = p_supplier_id and d.doc_type = required.req and d.superseded_at is null
      and d.verification_status <> 'Needs Resubmission'
  );
$$;

-- -----------------------------------------------------------------------------
-- Guards
-- -----------------------------------------------------------------------------
create or replace function public.new_guard_supplier_profiles()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    new.ifsc_code := upper(coalesce(new.ifsc_code, ''));
    new.updated_at := now();
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Supplier records are created only through register_supplier_onboarding().
    raise exception 'Use supplier registration to create a supplier profile' using errcode = '42501';
  end if;

  if new.verification_status is distinct from old.verification_status
     or new.rejection_reason is distinct from old.rejection_reason
     or new.requested_docs_note is distinct from old.requested_docs_note
     or new.admin_notes is distinct from old.admin_notes
     or new.submitted_at is distinct from old.submitted_at
     or new.reviewed_at is distinct from old.reviewed_at
     or new.reviewed_by is distinct from old.reviewed_by
     or new.approved_at is distinct from old.approved_at
     or new.suspended_at is distinct from old.suspended_at
     or new.aadhaar_verified is distinct from old.aadhaar_verified then
    raise exception 'Verification status fields can only be changed by PicklePro administrators' using errcode = '42501';
  end if;

  if old.verification_status not in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED') and (
       new.org_name is distinct from old.org_name
    or new.supplier_type is distinct from old.supplier_type
    or new.aadhaar_last4 is distinct from old.aadhaar_last4
    or new.account_holder_name is distinct from old.account_holder_name
    or new.bank_name is distinct from old.bank_name
    or new.account_number is distinct from old.account_number
    or new.ifsc_code is distinct from old.ifsc_code
    or new.gstin is distinct from old.gstin
    or new.pan_number is distinct from old.pan_number
    or new.fssai_or_reg_no is distinct from old.fssai_or_reg_no
  ) then
    raise exception 'Verified business and bank details are locked while the application is %', old.verification_status
      using errcode = '42501';
  end if;

  new.id := old.id;
  new.created_at := old.created_at;
  new.ifsc_code := upper(coalesce(new.ifsc_code, ''));
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists new_guard_supplier_profiles on public.supplier_profiles;
create trigger new_guard_supplier_profiles
  before insert or update on public.supplier_profiles
  for each row execute function public.new_guard_supplier_profiles();

create or replace function public.new_guard_supplier_documents()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.supplier_id is distinct from (select auth.uid()) then
      raise exception 'You can only upload documents for your own application' using errcode = '42501';
    end if;
    if not public.supplier_application_editable(new.supplier_id) then
      raise exception 'Documents can only be added while the application is a draft or needs correction' using errcode = '42501';
    end if;
    if not public.new_my_storage_object_exists('supplier-documents', new.storage_path) then
      raise exception 'Uploaded file was not found in your secure storage folder' using errcode = 'P0002';
    end if;
    new.storage_bucket := 'supplier-documents';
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

drop trigger if exists new_guard_supplier_documents on public.supplier_documents;
create trigger new_guard_supplier_documents
  before insert or update on public.supplier_documents
  for each row execute function public.new_guard_supplier_documents();

create or replace function public.new_after_supplier_document_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.doc_type <> 'other' then
    update public.supplier_documents
       set superseded_at = now()
     where supplier_id = new.supplier_id
       and doc_type = new.doc_type
       and id <> new.id
       and superseded_at is null;
  end if;

  insert into public.supplier_audit_logs (supplier_id, actor_user_id, actor_role, actor_name, action, note)
  values (new.supplier_id, new.supplier_id, 'supplier', public.new_actor_display_name(new.supplier_id),
          'Uploaded document: ' || replace(new.doc_type, '_', ' '), new.file_name);
  return new;
end;
$$;

drop trigger if exists new_after_supplier_document_insert on public.supplier_documents;
create trigger new_after_supplier_document_insert
  after insert on public.supplier_documents
  for each row execute function public.new_after_supplier_document_insert();

-- -----------------------------------------------------------------------------
-- RLS (PII: bank + Aadhaar fields visible only to the owner and administrators)
-- -----------------------------------------------------------------------------
drop policy if exists "new_supplier_profiles_select" on public.supplier_profiles;
create policy "new_supplier_profiles_select" on public.supplier_profiles
  for select to authenticated
  using (id = (select auth.uid()) or public.is_admin());

drop policy if exists "new_supplier_profiles_update_own" on public.supplier_profiles;
create policy "new_supplier_profiles_update_own" on public.supplier_profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists "new_supplier_docs_select" on public.supplier_documents;
create policy "new_supplier_docs_select" on public.supplier_documents
  for select to authenticated
  using (supplier_id = (select auth.uid()) or public.is_admin());

drop policy if exists "new_supplier_docs_insert_own" on public.supplier_documents;
create policy "new_supplier_docs_insert_own" on public.supplier_documents
  for insert to authenticated
  with check (supplier_id = (select auth.uid()));

drop policy if exists "new_supplier_audit_select" on public.supplier_audit_logs;
create policy "new_supplier_audit_select" on public.supplier_audit_logs
  for select to authenticated
  using (supplier_id = (select auth.uid()) or public.is_admin());

revoke all on public.supplier_profiles, public.supplier_documents, public.supplier_audit_logs from anon;
revoke insert, delete, truncate on public.supplier_profiles from authenticated;
revoke update, delete, truncate on public.supplier_documents from authenticated;
revoke insert, update, delete, truncate on public.supplier_audit_logs from authenticated;

-- -----------------------------------------------------------------------------
-- RPC: supplier registration (creates/updates the draft profile + supplier role)
-- Signature matches the existing frontend call.
-- -----------------------------------------------------------------------------
create or replace function public.register_supplier_onboarding(
  p_org_name text,
  p_supplier_type text,
  p_contact_person text,
  p_email text,
  p_mobile text,
  p_aadhaar_last4 text,
  p_aadhaar_verified boolean,
  p_account_holder_name text,
  p_bank_name text,
  p_account_number text,
  p_ifsc_code text,
  p_branch_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.supplier_profiles;
  v_existing public.supplier_profiles;
begin
  if v_uid is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  if public.is_admin() then
    raise exception 'Administrator accounts cannot register as suppliers' using errcode = '42501';
  end if;
  if coalesce(trim(p_org_name), '') = '' or coalesce(trim(p_contact_person), '') = '' then
    raise exception 'Organisation name and contact person are required' using errcode = '22023';
  end if;
  if coalesce(p_aadhaar_last4, '') !~ '^[0-9]{4}$' then
    raise exception 'Aadhaar reference must be the last 4 digits' using errcode = '22023';
  end if;
  if not coalesce(p_aadhaar_verified, false) then
    raise exception 'Aadhaar verification consent is required' using errcode = '22023';
  end if;
  if coalesce(trim(p_account_number), '') !~ '^[0-9]{9,18}$' then
    raise exception 'Bank account number must be 9–18 digits' using errcode = '22023';
  end if;
  if upper(coalesce(trim(p_ifsc_code), '')) !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
    raise exception 'Enter a valid IFSC code' using errcode = '22023';
  end if;

  select * into v_existing from public.supplier_profiles where id = v_uid for update;
  if found and v_existing.verification_status not in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED') then
    raise exception 'Supplier details are locked while the application is %', v_existing.verification_status
      using errcode = '22023';
  end if;

  insert into public.supplier_profiles as sp (
    id, org_name, supplier_type, contact_person, email, mobile, aadhaar_last4, aadhaar_verified,
    account_holder_name, bank_name, account_number, ifsc_code, branch_name
  ) values (
    v_uid, trim(p_org_name), p_supplier_type, trim(p_contact_person), trim(p_email), trim(p_mobile),
    p_aadhaar_last4, true, trim(p_account_holder_name), trim(p_bank_name), trim(p_account_number),
    upper(trim(p_ifsc_code)), trim(p_branch_name)
  )
  on conflict (id) do update set
    org_name = excluded.org_name,
    supplier_type = excluded.supplier_type,
    contact_person = excluded.contact_person,
    email = excluded.email,
    mobile = excluded.mobile,
    aadhaar_last4 = excluded.aadhaar_last4,
    aadhaar_verified = excluded.aadhaar_verified,
    account_holder_name = excluded.account_holder_name,
    bank_name = excluded.bank_name,
    account_number = excluded.account_number,
    ifsc_code = excluded.ifsc_code,
    branch_name = excluded.branch_name
  returning * into v_row;

  perform public.new_grant_role(v_uid, 'supplier', v_uid);
  perform public.new_revoke_role(v_uid, 'customer', v_uid);

  insert into public.supplier_audit_logs (supplier_id, actor_user_id, actor_role, actor_name, action, to_status)
  values (v_uid, v_uid, 'supplier', public.new_actor_display_name(v_uid),
          case when v_existing.id is null then 'Registered supplier profile' else 'Updated supplier registration details' end,
          v_row.verification_status);

  return to_jsonb(v_row);
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: supplier submits / resubmits for verification
-- -----------------------------------------------------------------------------
create or replace function public.submit_supplier_application(p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.supplier_profiles;
  v_from text;
  v_missing text[];
  v_admin record;
begin
  if v_uid is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  select * into v_row from public.supplier_profiles where id = v_uid for update;
  if not found then
    raise exception 'Supplier registration not found' using errcode = 'P0002';
  end if;
  v_from := v_row.verification_status;
  if v_from not in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED') then
    raise exception 'Application cannot be submitted while %', v_from using errcode = '22023';
  end if;

  v_missing := public.new_supplier_missing_documents(v_uid);
  if array_length(v_missing, 1) > 0 then
    raise exception 'Upload required document(s): %', array_to_string(v_missing, ', ') using errcode = '22023';
  end if;

  update public.supplier_profiles
     set verification_status = 'PENDING',
         submitted_at = now(),
         rejection_reason = '',
         requested_docs_note = ''
   where id = v_uid
  returning * into v_row;

  perform public.new_grant_role(v_uid, 'supplier', v_uid);

  insert into public.supplier_audit_logs (supplier_id, actor_user_id, actor_role, actor_name, action, from_status, to_status, note)
  values (v_uid, v_uid, 'supplier', public.new_actor_display_name(v_uid),
          case when v_from in ('REJECTED', 'RESUBMISSION_REQUIRED')
               then 'Resubmitted application after corrections'
               else 'Submitted supplier application for verification' end,
          v_from, 'PENDING', coalesce(p_note, ''));

  for v_admin in
    select distinct r.user_id from public.platform_user_roles r
    where r.role_id in ('verification_admin', 'super_admin') and r.revoked_at is null
  loop
    perform public.new_notify_user(v_admin.user_id, 'supplier', 'New supplier application',
      v_row.org_name || ' submitted documents for verification.',
      'document-text-outline', '/manufacturer/newAdminSupplierApprovals');
  end loop;

  return to_jsonb(v_row);
end;
$$;

-- -----------------------------------------------------------------------------
-- RPC: admin decision on a supplier application
-- -----------------------------------------------------------------------------
create or replace function public.admin_review_supplier_application(
  p_supplier_id uuid,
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
  v_row public.supplier_profiles;
  v_from text;
  v_to text;
  v_note text := trim(coalesce(p_note, ''));
  v_action_label text;
  v_title text;
  v_body text;
  v_icon text;
begin
  if v_admin is null or not public.is_admin() then
    raise exception 'Only PicklePro administrators can review supplier applications' using errcode = '42501';
  end if;
  if p_supplier_id = v_admin then
    raise exception 'Administrators cannot review their own application' using errcode = '42501';
  end if;

  select * into v_row from public.supplier_profiles where id = p_supplier_id for update;
  if not found then
    raise exception 'Supplier application not found' using errcode = 'P0002';
  end if;
  v_from := v_row.verification_status;

  if p_action = 'start_review' and v_from = 'PENDING' then
    v_to := 'UNDER_REVIEW'; v_action_label := 'Marked application Under Review';
  elsif p_action = 'approve' and v_from in ('PENDING', 'UNDER_REVIEW') then
    v_to := 'APPROVED'; v_action_label := 'Approved supplier application';
    if exists (select 1 from public.supplier_documents d
               where d.supplier_id = p_supplier_id and d.superseded_at is null
                 and d.verification_status = 'Needs Resubmission') then
      raise exception 'Resolve documents marked Needs Resubmission before approving' using errcode = '22023';
    end if;
  elsif p_action = 'reject' and v_from in ('PENDING', 'UNDER_REVIEW') then
    v_to := 'REJECTED'; v_action_label := 'Rejected supplier application';
  elsif p_action = 'request_docs' and v_from in ('PENDING', 'UNDER_REVIEW') then
    v_to := 'RESUBMISSION_REQUIRED'; v_action_label := 'Requested document corrections';
  elsif p_action = 'suspend' and v_from = 'APPROVED' then
    v_to := 'SUSPENDED'; v_action_label := 'Suspended supplier account';
  elsif p_action = 'reactivate' and v_from = 'SUSPENDED' then
    v_to := 'APPROVED'; v_action_label := 'Reactivated supplier account';
  else
    raise exception 'Cannot % a supplier application with status %', replace(p_action, '_', ' '), v_from
      using errcode = '22023';
  end if;

  if p_action in ('reject', 'request_docs', 'suspend') and v_note = '' then
    raise exception 'A clear reason is required for this action' using errcode = '22023';
  end if;

  update public.supplier_profiles
     set verification_status = v_to,
         reviewed_at = now(),
         reviewed_by = v_admin,
         admin_notes = coalesce(trim(p_admin_notes), admin_notes),
         approved_at = case when v_to = 'APPROVED' then now() else approved_at end,
         suspended_at = case when v_to = 'SUSPENDED' then now() when p_action = 'reactivate' then null else suspended_at end,
         rejection_reason = case when v_to in ('REJECTED', 'SUSPENDED') then v_note
                                 when v_to = 'APPROVED' then '' else rejection_reason end,
         requested_docs_note = case when v_to = 'RESUBMISSION_REQUIRED' then v_note
                                    when v_to = 'APPROVED' then '' else requested_docs_note end
   where id = p_supplier_id
  returning * into v_row;

  if v_to = 'APPROVED' then
    perform public.new_grant_role(p_supplier_id, 'supplier', v_admin);
  end if;

  insert into public.supplier_audit_logs (supplier_id, actor_user_id, actor_role, actor_name, action, from_status, to_status, note)
  values (p_supplier_id, v_admin, 'admin', public.new_actor_display_name(v_admin), v_action_label, v_from, v_to, v_note);

  if v_to = 'APPROVED' then
    v_title := case when p_action = 'reactivate' then 'Supplier Account Reactivated' else 'Supplier Application Approved!' end;
    v_body := 'Your supplier workspace is verified. Supplier operations are now enabled.';
    v_icon := 'checkmark-circle-outline';
  elsif v_to = 'REJECTED' then
    v_title := 'Supplier Application Rejected';
    v_body := 'Your supplier application was rejected: ' || v_note;
    v_icon := 'alert-circle-outline';
  elsif v_to = 'RESUBMISSION_REQUIRED' then
    v_title := 'Additional Documents Requested';
    v_body := 'Please correct and resubmit: ' || v_note;
    v_icon := 'document-attach-outline';
  elsif v_to = 'SUSPENDED' then
    v_title := 'Supplier Account Suspended';
    v_body := 'Your account access has been suspended: ' || v_note;
    v_icon := 'ban-outline';
  else
    v_title := 'Supplier Application Update';
    v_body := 'Your application is now under review.';
    v_icon := 'shield-checkmark-outline';
  end if;
  perform public.new_notify_user(p_supplier_id, 'supplier', v_title, v_body, v_icon, '/supplier/newVerificationStatus');

  return to_jsonb(v_row);
end;
$$;

create or replace function public.admin_set_supplier_document_status(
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
  v_doc public.supplier_documents;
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

  select * into v_doc from public.supplier_documents where id = p_document_id and superseded_at is null;
  if not found then
    raise exception 'Document not found' using errcode = 'P0002';
  end if;
  if v_doc.supplier_id = v_admin then
    raise exception 'Administrators cannot review their own documents' using errcode = '42501';
  end if;

  update public.supplier_documents
     set verification_status = p_status,
         admin_note = trim(coalesce(p_note, '')),
         reviewed_by = v_admin,
         reviewed_at = now()
   where id = p_document_id
  returning * into v_doc;

  insert into public.supplier_audit_logs (supplier_id, actor_user_id, actor_role, actor_name, action, note)
  values (v_doc.supplier_id, v_admin, 'admin', public.new_actor_display_name(v_admin),
          'Marked ' || replace(v_doc.doc_type, '_', ' ') || ' as ' || p_status, trim(coalesce(p_note, '')));

  perform public.new_notify_user(v_doc.supplier_id, 'supplier', 'Document ' || p_status,
    'Your document (' || replace(v_doc.doc_type, '_', ' ') || ') was marked ' || p_status
      || case when trim(coalesce(p_note, '')) <> '' then '. Note: ' || trim(p_note) else '' end,
    case when p_status = 'Verified' then 'checkmark-circle-outline' else 'alert-circle-outline' end,
    '/supplier/newVerificationStatus');

  return to_jsonb(v_doc);
end;
$$;

-- -----------------------------------------------------------------------------
-- Privileges
-- -----------------------------------------------------------------------------
revoke execute on function public.supplier_application_editable(uuid) from public, anon;
grant execute on function public.supplier_application_editable(uuid) to authenticated;
revoke execute on function public.is_approved_supplier() from public, anon;
grant execute on function public.is_approved_supplier() to authenticated;
revoke execute on function public.new_supplier_missing_documents(uuid) from public, anon, authenticated;
revoke execute on function public.new_after_supplier_document_insert() from public, anon, authenticated;

revoke execute on function public.register_supplier_onboarding(text, text, text, text, text, text, boolean, text, text, text, text, text) from public, anon;
grant execute on function public.register_supplier_onboarding(text, text, text, text, text, text, boolean, text, text, text, text, text) to authenticated;
revoke execute on function public.submit_supplier_application(text) from public, anon;
grant execute on function public.submit_supplier_application(text) to authenticated;
revoke execute on function public.admin_review_supplier_application(uuid, text, text, text) from public, anon;
grant execute on function public.admin_review_supplier_application(uuid, text, text, text) to authenticated;
revoke execute on function public.admin_set_supplier_document_status(uuid, text, text) from public, anon;
grant execute on function public.admin_set_supplier_document_status(uuid, text, text) to authenticated;
