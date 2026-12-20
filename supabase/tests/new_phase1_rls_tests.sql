-- =============================================================================
-- PicklePro Phase 1 · database-level authorization tests
-- Runs against a live project as the database owner. Every probe switches to
-- the `authenticated` (or `anon`) API role with forged JWT claims, exactly as
-- PostgREST / Storage do, so RLS, grants and guard triggers are exercised.
-- Fixture users are the p1test.*@picklepro.test accounts (see report).
-- Output: one row per check: (seq, area, check_name, expected, actual, pass).
-- =============================================================================

create or replace function pg_temp.t_as(p_uid uuid, p_sql text, p_role text default 'authenticated')
returns text
language plpgsql
as $$
declare
  v_out text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_uid, 'role', p_role, 'email', 'x@picklepro.test')::text end, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v_out;
    execute 'reset role';
    return 'OK:' || coalesce(v_out, '');
  exception when others then
    execute 'reset role';
    return 'ERR:' || sqlerrm;
  end;
end;
$$;

create temp table t_results (seq serial, area text, check_name text, expected text, actual text, pass boolean);

create or replace function pg_temp.t_check(p_area text, p_name text, p_expected text, p_actual text)
returns void
language plpgsql
as $$
begin
  insert into t_results (area, check_name, expected, actual, pass)
  values (p_area, p_name, p_expected, left(p_actual, 220),
          case when p_expected = 'OK' then p_actual like 'OK:%'
               when p_expected = 'ERR' then p_actual like 'ERR:%'
               else p_actual = p_expected end);
end;
$$;

-- Fixture ids
--   C  = 11111111-0000-4000-8000-000000000001 customer
--   M  = 11111111-0000-4000-8000-000000000002 manufacturer applicant
--   S  = 11111111-0000-4000-8000-000000000003 supplier applicant
--   A  = 11111111-0000-4000-8000-000000000004 verification admin
--   X  = 11111111-0000-4000-8000-000000000005 attacker (plain customer)
--   S2 = 11111111-0000-4000-8000-000000000006 second supplier
do $t$
declare
  c  constant uuid := '11111111-0000-4000-8000-000000000001';
  m  constant uuid := '11111111-0000-4000-8000-000000000002';
  s  constant uuid := '11111111-0000-4000-8000-000000000003';
  a  constant uuid := '11111111-0000-4000-8000-000000000004';
  x  constant uuid := '11111111-0000-4000-8000-000000000005';
  s2 constant uuid := '11111111-0000-4000-8000-000000000006';
  r text;
  v_doc uuid;
begin
  -- ===================== 1. Customer: direct access =====================
  perform pg_temp.t_check('customer', 'profile auto-created by signup trigger with role customer', 'OK:customer',
    pg_temp.t_as(c, $q$select role from public.customer_profiles where id = '11111111-0000-4000-8000-000000000001'$q$));
  perform pg_temp.t_check('customer', 'signup metadata role=super_admin ignored (roles = customer)', 'OK:["customer"]',
    pg_temp.t_as(c, $q$select (public.get_my_auth_context()->'roles')::text$q$));
  perform pg_temp.t_check('customer', 'customer edits own display name', 'OK',
    pg_temp.t_as(c, $q$update public.customer_profiles set full_name = 'Test Customer Edited' where id = auth.uid() returning full_name$q$));
  perform pg_temp.t_check('customer', 'customer cannot read another profile', 'OK:0',
    pg_temp.t_as(c, $q$select count(*)::text from public.customer_profiles where id <> auth.uid()$q$));
  perform pg_temp.t_check('security', 'customer cannot set own profile role to super_admin', 'ERR',
    pg_temp.t_as(x, $q$update public.customer_profiles set role = 'super_admin' where id = auth.uid() returning role$q$));
  perform pg_temp.t_check('security', 'customer cannot insert a platform role for self', 'ERR',
    pg_temp.t_as(x, $q$insert into public.platform_user_roles (user_id, role_id) values (auth.uid(), 'super_admin') returning role_id$q$));
  perform pg_temp.t_check('security', 'customer cannot update/un-revoke role rows', 'ERR',
    pg_temp.t_as(x, $q$update public.platform_user_roles set role_id = 'super_admin' where user_id = auth.uid() returning role_id$q$));
  perform pg_temp.t_check('security', 'customer cannot call internal new_grant_role', 'ERR',
    pg_temp.t_as(x, $q$select public.new_grant_role(auth.uid(), 'super_admin', null)::text$q$));
  perform pg_temp.t_check('security', 'customer cannot call new_bootstrap_super_admin', 'ERR',
    pg_temp.t_as(x, $q$select public.new_bootstrap_super_admin('p1test.attacker@picklepro.test')::text$q$));
  perform pg_temp.t_check('security', 'anon cannot call get_my_auth_context', 'ERR',
    pg_temp.t_as(null, $q$select public.get_my_auth_context()::text$q$, 'anon'));
  perform pg_temp.t_check('security', 'anon cannot read customer profiles', 'ERR',
    pg_temp.t_as(null, $q$select count(*)::text from public.customer_profiles$q$, 'anon'));
  perform pg_temp.t_check('security', 'customer is not admin', 'OK:false',
    pg_temp.t_as(x, $q$select public.is_admin()::text$q$));

  -- ===================== 3-5. Manufacturer registration / docs / pending =====================
  perform pg_temp.t_check('manufacturer', 'applicant creates own application; forged status APPROVED forced to DRAFT', 'OK:DRAFT',
    pg_temp.t_as(m, $q$insert into public.manufacturer_profiles (id, full_name, business_email, mobile_number, status, company_name, business_type)
                     values (auth.uid(), 'Test Manufacturer', 'p1test.manufacturer@picklepro.test', '9000000000', 'APPROVED', 'Test Pickles Pvt', 'Private Limited Company')
                     returning status$q$));
  perform pg_temp.t_check('manufacturer', 'register_manufacturer_role succeeds for own draft', 'OK',
    pg_temp.t_as(m, $q$select public.register_manufacturer_role()::text$q$));
  perform pg_temp.t_check('manufacturer', 'manufacturer role granted, customer role dropped', 'OK:["manufacturer"]',
    pg_temp.t_as(m, $q$select (public.get_my_auth_context()->'roles')::text$q$));
  perform pg_temp.t_check('manufacturer', 'email_verified mirrors Supabase Auth confirmation', 'OK:true',
    pg_temp.t_as(m, $q$update public.manufacturer_profiles set city = 'Guntur' where id = auth.uid() returning email_verified::text$q$));
  perform pg_temp.t_check('manufacturer', 'applicant saves KYC details while DRAFT', 'OK',
    pg_temp.t_as(m, $q$update public.manufacturer_profiles set fssai_number = '12345678901234', pan_number = 'ABCDE1234F', gstin = '37ABCDE1234F1Z5',
                     business_reg_number = 'U15400AP2020PTC000001', terms_accepted = true, terms_accepted_at = now(), current_step = 3
                     where id = auth.uid() returning status$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot approve self by updating status', 'ERR',
    pg_temp.t_as(m, $q$update public.manufacturer_profiles set status = 'APPROVED' where id = auth.uid() returning status$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot call admin review RPC on self', 'ERR',
    pg_temp.t_as(m, $q$select public.admin_review_manufacturer_application(auth.uid(), 'approve', '', null)::text$q$));
  perform pg_temp.t_check('security', 'attacker cannot create application for another user', 'ERR',
    pg_temp.t_as(x, $q$insert into public.manufacturer_profiles (id, full_name) values ('11111111-0000-4000-8000-000000000006', 'Spoof') returning id::text$q$));
  perform pg_temp.t_check('security', 'attacker cannot read manufacturer application', 'OK:0',
    pg_temp.t_as(x, $q$select count(*)::text from public.manufacturer_profiles$q$));
  perform pg_temp.t_check('manufacturer', 'submit blocked until required documents uploaded', 'ERR',
    pg_temp.t_as(m, $q$select public.submit_manufacturer_application('')::text$q$));

  -- Storage uploads (Storage API performs this insert as the signed-in user)
  perform pg_temp.t_check('security', 'manufacturer cannot upload into another user''s storage folder', 'ERR',
    pg_temp.t_as(m, $q$insert into storage.objects (bucket_id, name, owner_id, metadata)
                     values ('manufacturer-documents', '11111111-0000-4000-8000-000000000005/fssai_certificate/1-x.pdf', auth.uid()::text, '{"mimetype":"application/pdf","size":1000}') returning name$q$));
  perform pg_temp.t_check('manufacturer', 'manufacturer uploads 4 required docs to private bucket (own folder)', 'OK:4',
    pg_temp.t_as(m, $q$with ins as (insert into storage.objects (bucket_id, name, owner_id, metadata)
                     select 'manufacturer-documents', auth.uid()::text || '/' || d || '/1000-' || d || '.pdf', auth.uid()::text, '{"mimetype":"application/pdf","size":1000}'::jsonb
                     from unnest(array['fssai_certificate','business_registration','pan_card','owner_id_proof']) d returning 1)
                     select count(*)::text from ins$q$));
  perform pg_temp.t_check('security', 'document record rejected when file is not in storage', 'ERR',
    pg_temp.t_as(m, $q$insert into public.manufacturer_documents (manufacturer_id, doc_type, file_name, mime_type, file_size_bytes, storage_path)
                     values (auth.uid(), 'gst_certificate', 'gst.pdf', 'application/pdf', 1000, auth.uid()::text || '/gst_certificate/missing.pdf') returning id::text$q$));
  perform pg_temp.t_check('manufacturer', 'document metadata rows recorded (forged Verified status reset to Uploaded)', 'OK:4|Uploaded',
    pg_temp.t_as(m, $q$with ins as (insert into public.manufacturer_documents (manufacturer_id, doc_type, file_name, mime_type, file_size_bytes, storage_path, verification_status)
                     select auth.uid(), d, d || '.pdf', 'application/pdf', 1000, auth.uid()::text || '/' || d || '/1000-' || d || '.pdf', 'Verified'
                     from unnest(array['fssai_certificate','business_registration','pan_card','owner_id_proof']) d returning verification_status)
                     select count(*)::text || '|' || min(verification_status) from ins$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot mark own document Verified', 'ERR',
    pg_temp.t_as(m, $q$update public.manufacturer_documents set verification_status = 'Verified' where manufacturer_id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot delete document records', 'ERR',
    pg_temp.t_as(m, $q$delete from public.manufacturer_documents where manufacturer_id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot write audit log', 'ERR',
    pg_temp.t_as(m, $q$insert into public.manufacturer_audit_logs (manufacturer_id, action) values (auth.uid(), 'Approved') returning id::text$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot call admin document RPC', 'ERR',
    pg_temp.t_as(m, $q$select public.admin_set_manufacturer_document_status((select id from public.manufacturer_documents where manufacturer_id = auth.uid() limit 1), 'Verified', '')::text$q$));
  perform pg_temp.t_check('manufacturer', 'manufacturer submits application -> PENDING', 'OK:PENDING',
    pg_temp.t_as(m, $q$select public.submit_manufacturer_application('Ready for review')->>'status'$q$));
  perform pg_temp.t_check('manufacturer', 'pending manufacturer is NOT an approved manufacturer', 'OK:false',
    pg_temp.t_as(m, $q$select public.is_approved_manufacturer()::text$q$));
  perform pg_temp.t_check('manufacturer', 'KYC fields locked while PENDING', 'ERR',
    pg_temp.t_as(m, $q$update public.manufacturer_profiles set fssai_number = '99999999999999' where id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('manufacturer', 'uploads blocked while PENDING', 'ERR',
    pg_temp.t_as(m, $q$insert into storage.objects (bucket_id, name, owner_id, metadata)
                     values ('manufacturer-documents', auth.uid()::text || '/gst_certificate/2000-gst.pdf', auth.uid()::text, '{"mimetype":"application/pdf","size":1000}') returning name$q$));
  perform pg_temp.t_check('manufacturer', 'resubmitting while PENDING is rejected', 'ERR',
    pg_temp.t_as(m, $q$select public.submit_manufacturer_application('')::text$q$));
  perform pg_temp.t_check('security', 'attacker cannot read manufacturer documents (table)', 'OK:0',
    pg_temp.t_as(x, $q$select count(*)::text from public.manufacturer_documents$q$));
  perform pg_temp.t_check('security', 'attacker cannot read manufacturer documents (storage)', 'OK:0',
    pg_temp.t_as(x, $q$select count(*)::text from storage.objects where bucket_id = 'manufacturer-documents'$q$));
  perform pg_temp.t_check('security', 'supplier cannot read manufacturer documents (storage)', 'OK:0',
    pg_temp.t_as(s, $q$select count(*)::text from storage.objects where bucket_id = 'manufacturer-documents'$q$));
  perform pg_temp.t_check('security', 'attacker cannot read bank details', 'OK:0',
    pg_temp.t_as(x, $q$select count(*)::text from public.manufacturer_bank_details$q$));

  -- ===================== 6-8. Admin review, rejection, resubmission, approval =====================
  perform pg_temp.t_check('admin', 'admin sees pending manufacturer application', 'OK:PENDING',
    pg_temp.t_as(a, $q$select status from public.manufacturer_profiles where id = '11111111-0000-4000-8000-000000000002'$q$));
  perform pg_temp.t_check('admin', 'admin can open manufacturer documents in storage', 'OK:4',
    pg_temp.t_as(a, $q$select count(*)::text from storage.objects where bucket_id = 'manufacturer-documents' and name like '11111111-0000-4000-8000-000000000002/%'$q$));
  perform pg_temp.t_check('admin', 'admin marks application Under Review', 'OK:UNDER_REVIEW',
    pg_temp.t_as(a, $q$select public.admin_review_manufacturer_application('11111111-0000-4000-8000-000000000002', 'start_review', '', null)->>'status'$q$));
  perform pg_temp.t_check('admin', 'admin verifies FSSAI certificate', 'OK:Verified',
    pg_temp.t_as(a, $q$select public.admin_set_manufacturer_document_status((select id from public.manufacturer_documents where manufacturer_id = '11111111-0000-4000-8000-000000000002' and doc_type = 'fssai_certificate' and superseded_at is null), 'Verified', 'Licence valid')->>'verification_status'$q$));
  perform pg_temp.t_check('admin', 'admin flags PAN card Needs Resubmission (note required)', 'ERR',
    pg_temp.t_as(a, $q$select public.admin_set_manufacturer_document_status((select id from public.manufacturer_documents where manufacturer_id = '11111111-0000-4000-8000-000000000002' and doc_type = 'pan_card' and superseded_at is null), 'Needs Resubmission', '')->>'verification_status'$q$));
  perform pg_temp.t_check('admin', 'admin flags PAN card Needs Resubmission with note', 'OK:Needs Resubmission',
    pg_temp.t_as(a, $q$select public.admin_set_manufacturer_document_status((select id from public.manufacturer_documents where manufacturer_id = '11111111-0000-4000-8000-000000000002' and doc_type = 'pan_card' and superseded_at is null), 'Needs Resubmission', 'PAN image is blurred')->>'verification_status'$q$));
  perform pg_temp.t_check('admin', 'approve blocked while a document needs resubmission', 'ERR',
    pg_temp.t_as(a, $q$select public.admin_review_manufacturer_application('11111111-0000-4000-8000-000000000002', 'approve', '', null)->>'status'$q$));
  perform pg_temp.t_check('admin', 'request corrections requires a reason', 'ERR',
    pg_temp.t_as(a, $q$select public.admin_review_manufacturer_application('11111111-0000-4000-8000-000000000002', 'request_docs', '  ', null)->>'status'$q$));
  perform pg_temp.t_check('admin', 'admin requests corrections -> RESUBMISSION_REQUIRED', 'OK:RESUBMISSION_REQUIRED',
    pg_temp.t_as(a, $q$select public.admin_review_manufacturer_application('11111111-0000-4000-8000-000000000002', 'request_docs', 'Upload a clear PAN card scan', null)->>'status'$q$));
  perform pg_temp.t_check('manufacturer', 'applicant sees requested correction note', 'OK:Upload a clear PAN card scan',
    pg_temp.t_as(m, $q$select requested_docs_note from public.manufacturer_profiles where id = auth.uid()$q$));
  perform pg_temp.t_check('manufacturer', 'applicant sees per-document admin note', 'OK:PAN image is blurred',
    pg_temp.t_as(m, $q$select admin_note from public.manufacturer_documents where manufacturer_id = auth.uid() and doc_type = 'pan_card' and superseded_at is null$q$));
  perform pg_temp.t_check('manufacturer', 'resubmit blocked until flagged doc is replaced', 'ERR',
    pg_temp.t_as(m, $q$select public.submit_manufacturer_application('')->>'status'$q$));
  perform pg_temp.t_check('manufacturer', 'applicant uploads replacement PAN to storage (allowed again)', 'OK',
    pg_temp.t_as(m, $q$with o as (insert into storage.objects (bucket_id, name, owner_id, metadata)
                     values ('manufacturer-documents', auth.uid()::text || '/pan_card/3000-pan-v2.pdf', auth.uid()::text, '{"mimetype":"application/pdf","size":1000}') returning name)
                     select 'x'$q$) );
  perform pg_temp.t_check('manufacturer', 'replacement PAN document record created', 'OK:Uploaded',
    pg_temp.t_as(m, $q$insert into public.manufacturer_documents (manufacturer_id, doc_type, file_name, mime_type, file_size_bytes, storage_path)
                     values (auth.uid(), 'pan_card', 'pan-v2.pdf', 'application/pdf', 1000, auth.uid()::text || '/pan_card/3000-pan-v2.pdf') returning verification_status$q$));
  perform pg_temp.t_check('manufacturer', 'old PAN kept as superseded history (2 rows, 1 current)', 'OK:2|1',
    pg_temp.t_as(m, $q$select count(*)::text || '|' || count(*) filter (where superseded_at is null)::text from public.manufacturer_documents where manufacturer_id = auth.uid() and doc_type = 'pan_card'$q$));
  perform pg_temp.t_check('manufacturer', 'applicant resubmits -> PENDING', 'OK:PENDING',
    pg_temp.t_as(m, $q$select public.submit_manufacturer_application('Replaced PAN')->>'status'$q$));
  perform pg_temp.t_check('admin', 'reject requires a reason', 'ERR',
    pg_temp.t_as(a, $q$select public.admin_review_manufacturer_application('11111111-0000-4000-8000-000000000002', 'reject', '', null)->>'status'$q$));
  perform pg_temp.t_check('admin', 'admin rejects with reason -> REJECTED', 'OK:REJECTED',
    pg_temp.t_as(a, $q$select public.admin_review_manufacturer_application('11111111-0000-4000-8000-000000000002', 'reject', 'FSSAI licence address does not match factory address', null)->>'status'$q$));
  perform pg_temp.t_check('manufacturer', 'applicant sees rejection reason', 'OK:FSSAI licence address does not match factory address',
    pg_temp.t_as(m, $q$select rejection_reason from public.manufacturer_profiles where id = auth.uid()$q$));
  perform pg_temp.t_check('manufacturer', 'rejected applicant may correct KYC fields', 'OK',
    pg_temp.t_as(m, $q$update public.manufacturer_profiles set manufacturing_unit_address = 'Plot 7, Guntur' where id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('manufacturer', 'rejected applicant resubmits -> PENDING', 'OK:PENDING',
    pg_temp.t_as(m, $q$select public.submit_manufacturer_application('Corrected address')->>'status'$q$));
  perform pg_temp.t_check('admin', 'admin approves -> APPROVED', 'OK:APPROVED',
    pg_temp.t_as(a, $q$select public.admin_review_manufacturer_application('11111111-0000-4000-8000-000000000002', 'approve', 'All documents verified', null)->>'status'$q$));
  perform pg_temp.t_check('manufacturer', 'approved manufacturer passes business gate', 'OK:true',
    pg_temp.t_as(m, $q$select public.is_approved_manufacturer()::text$q$));
  perform pg_temp.t_check('manufacturer', 'auth context reports APPROVED', 'OK:APPROVED',
    pg_temp.t_as(m, $q$select public.get_my_auth_context()->>'manufacturer_status'$q$));
  perform pg_temp.t_check('manufacturer', 'approved KYC fields locked', 'ERR',
    pg_temp.t_as(m, $q$update public.manufacturer_profiles set gstin = '' where id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('admin', 'audit trail records admin identity on every decision', 'OK:4|4',
    pg_temp.t_as(a, $q$select count(*)::text || '|' || count(*) filter (where actor_user_id = '11111111-0000-4000-8000-000000000004' and actor_name = 'Test Verification Admin')::text
                     from public.manufacturer_audit_logs where manufacturer_id = '11111111-0000-4000-8000-000000000002' and actor_role = 'admin' and to_status is not null$q$));
  perform pg_temp.t_check('admin', 'full history kept (submissions, uploads, decisions)', 'OK:true',
    pg_temp.t_as(m, $q$select (count(*) >= 12)::text from public.manufacturer_audit_logs where manufacturer_id = auth.uid()$q$));
  perform pg_temp.t_check('manufacturer', 'applicant received decision notifications', 'OK:true',
    pg_temp.t_as(m, $q$select (count(*) >= 4)::text from public.notifications where user_id = auth.uid()$q$));
  perform pg_temp.t_check('security', 'user cannot rewrite notification text', 'ERR',
    pg_temp.t_as(m, $q$update public.notifications set title = 'hacked' where user_id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('security', 'user can mark own notifications read', 'OK',
    pg_temp.t_as(m, $q$update public.notifications set unread = false where user_id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('security', 'user cannot read others'' notifications', 'OK:0',
    pg_temp.t_as(x, $q$select count(*)::text from public.notifications where user_id <> auth.uid()$q$));
  perform pg_temp.t_check('security', 'user cannot forge notifications', 'ERR',
    pg_temp.t_as(x, $q$insert into public.notifications (user_id, title) values ('11111111-0000-4000-8000-000000000002', 'You are approved') returning id::text$q$));
  perform pg_temp.t_check('security', 'admin cannot register as a manufacturer', 'ERR',
    pg_temp.t_as(a, $q$insert into public.manufacturer_profiles (id, full_name) values (auth.uid(), 'Admin') returning id::text$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot review a supplier application', 'ERR',
    pg_temp.t_as(m, $q$select public.admin_review_supplier_application('11111111-0000-4000-8000-000000000003', 'approve', '', null)::text$q$));
end;
$t$;

-- ===================== 9-14. Supplier registration / docs / review =====================
do $t$
begin
  perform pg_temp.t_check('security', 'supplier cannot insert supplier profile directly (RPC only)', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$insert into public.supplier_profiles (id, org_name, verification_status) values (auth.uid(), 'Direct', 'APPROVED') returning id::text$q$));
  perform pg_temp.t_check('supplier', 'registration validates IFSC', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.register_supplier_onboarding('Test FPO', 'Farmer Producer Organization', 'Test Supplier', 'p1test.supplier@picklepro.test', '9000000000', '1234', true, 'Test FPO', 'SBI', '123456789012', 'BADIFSC', 'Guntur')::text$q$));
  perform pg_temp.t_check('supplier', 'registration requires Aadhaar consent', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.register_supplier_onboarding('Test FPO', 'Farmer Producer Organization', 'Test Supplier', 'p1test.supplier@picklepro.test', '9000000000', '1234', false, 'Test FPO', 'SBI', '123456789012', 'SBIN0001234', 'Guntur')::text$q$));
  perform pg_temp.t_check('supplier', 'supplier registers via RPC -> DRAFT', 'OK:DRAFT',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.register_supplier_onboarding('Test FPO', 'Farmer Producer Organization', 'Test Supplier', 'p1test.supplier@picklepro.test', '9000000000', '1234', true, 'Test FPO', 'SBI', '123456789012', 'sbin0001234', 'Guntur')->>'verification_status'$q$));
  perform pg_temp.t_check('supplier', 'supplier role granted, customer role dropped', 'OK:["supplier"]',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select (public.get_my_auth_context()->'roles')::text$q$));
  perform pg_temp.t_check('security', 'supplier cannot approve self by updating status', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$update public.supplier_profiles set verification_status = 'APPROVED' where id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('security', 'supplier cannot call admin review RPC', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.admin_review_supplier_application(auth.uid(), 'approve', '', null)::text$q$));
  perform pg_temp.t_check('supplier', 'supplier edits draft details (GSTIN, PAN)', 'OK',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$update public.supplier_profiles set gstin = '37ABCDE1234F1Z5', pan_number = 'ABCDE1234F', city = 'Guntur' where id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('supplier', 'submit blocked until required documents uploaded', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.submit_supplier_application('')::text$q$));
  perform pg_temp.t_check('security', 'supplier cannot upload into another supplier''s storage folder', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$insert into storage.objects (bucket_id, name, owner_id, metadata)
                     values ('supplier-documents', '11111111-0000-4000-8000-000000000006/pan_card/1-x.pdf', auth.uid()::text, '{"mimetype":"application/pdf","size":1000}') returning name$q$));
  perform pg_temp.t_check('supplier', 'supplier uploads GST, PAN, business reg, bank proof to private bucket', 'OK:4',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$with ins as (insert into storage.objects (bucket_id, name, owner_id, metadata)
                     select 'supplier-documents', auth.uid()::text || '/' || d || '/1000-' || d || '.pdf', auth.uid()::text, '{"mimetype":"application/pdf","size":1000}'::jsonb
                     from unnest(array['gst_certificate','pan_card','business_registration','bank_proof']) d returning 1)
                     select count(*)::text from ins$q$));
  perform pg_temp.t_check('security', 'supplier cannot register a document stored in someone else''s folder', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$insert into public.supplier_documents (supplier_id, doc_type, file_name, mime_type, file_size_bytes, storage_path)
                     values (auth.uid(), 'other', 'x.pdf', 'application/pdf', 1000, '11111111-0000-4000-8000-000000000002/pan_card/1000-pan_card.pdf') returning id::text$q$));
  perform pg_temp.t_check('supplier', 'supplier document metadata recorded', 'OK:4|Uploaded',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$with ins as (insert into public.supplier_documents (supplier_id, doc_type, file_name, mime_type, file_size_bytes, storage_path, verification_status)
                     select auth.uid(), d, d || '.pdf', 'application/pdf', 1000, auth.uid()::text || '/' || d || '/1000-' || d || '.pdf', 'Verified'
                     from unnest(array['gst_certificate','pan_card','business_registration','bank_proof']) d returning verification_status)
                     select count(*)::text || '|' || min(verification_status) from ins$q$));
  perform pg_temp.t_check('security', 'supplier cannot mark own document Verified', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$update public.supplier_documents set verification_status = 'Verified' where supplier_id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('supplier', 'supplier submits -> PENDING', 'OK:PENDING',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.submit_supplier_application('')->>'verification_status'$q$));
  perform pg_temp.t_check('supplier', 'pending supplier is NOT an approved supplier', 'OK:false',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.is_approved_supplier()::text$q$));
  perform pg_temp.t_check('supplier', 'bank details locked while PENDING', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$update public.supplier_profiles set account_number = '999999999999' where id = auth.uid() returning id::text$q$));
  perform pg_temp.t_check('supplier', 'registration RPC cannot overwrite details while PENDING', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.register_supplier_onboarding('Renamed', 'Farmer Producer Organization', 'Test Supplier', 'p1test.supplier@picklepro.test', '9000000000', '1234', true, 'Test FPO', 'SBI', '123456789012', 'SBIN0001234', 'Guntur')::text$q$));
  perform pg_temp.t_check('security', 'other supplier cannot read supplier profile', 'OK:0',
    pg_temp.t_as('11111111-0000-4000-8000-000000000006', $q$select count(*)::text from public.supplier_profiles$q$));
  perform pg_temp.t_check('security', 'other supplier cannot read supplier documents (table)', 'OK:0',
    pg_temp.t_as('11111111-0000-4000-8000-000000000006', $q$select count(*)::text from public.supplier_documents$q$));
  perform pg_temp.t_check('security', 'other supplier cannot read supplier documents (storage)', 'OK:0',
    pg_temp.t_as('11111111-0000-4000-8000-000000000006', $q$select count(*)::text from storage.objects where bucket_id = 'supplier-documents'$q$));
  perform pg_temp.t_check('security', 'manufacturer cannot read supplier documents (storage)', 'OK:0',
    pg_temp.t_as('11111111-0000-4000-8000-000000000002', $q$select count(*)::text from storage.objects where bucket_id = 'supplier-documents'$q$));
  perform pg_temp.t_check('security', 'anon cannot read storage objects', 'OK:0',
    pg_temp.t_as(null, $q$select count(*)::text from storage.objects where bucket_id in ('supplier-documents','manufacturer-documents')$q$, 'anon'));

  perform pg_temp.t_check('admin', 'admin sees pending supplier application', 'OK:PENDING',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select verification_status from public.supplier_profiles where id = '11111111-0000-4000-8000-000000000003'$q$));
  perform pg_temp.t_check('admin', 'admin can open supplier documents in storage', 'OK:4',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select count(*)::text from storage.objects where bucket_id = 'supplier-documents' and name like '11111111-0000-4000-8000-000000000003/%'$q$));
  perform pg_temp.t_check('admin', 'admin verifies supplier GST certificate', 'OK:Verified',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select public.admin_set_supplier_document_status((select id from public.supplier_documents where supplier_id = '11111111-0000-4000-8000-000000000003' and doc_type = 'gst_certificate' and superseded_at is null), 'Verified', 'GSTIN active')->>'verification_status'$q$));
  perform pg_temp.t_check('admin', 'admin flags bank proof Needs Resubmission', 'OK:Needs Resubmission',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select public.admin_set_supplier_document_status((select id from public.supplier_documents where supplier_id = '11111111-0000-4000-8000-000000000003' and doc_type = 'bank_proof' and superseded_at is null), 'Needs Resubmission', 'Cancelled cheque name mismatch')->>'verification_status'$q$));
  perform pg_temp.t_check('admin', 'supplier approve blocked while a doc needs resubmission', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select public.admin_review_supplier_application('11111111-0000-4000-8000-000000000003', 'approve', '', null)::text$q$));
  perform pg_temp.t_check('admin', 'admin requests supplier corrections -> RESUBMISSION_REQUIRED', 'OK:RESUBMISSION_REQUIRED',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select public.admin_review_supplier_application('11111111-0000-4000-8000-000000000003', 'request_docs', 'Upload a cancelled cheque in the FPO name', null)->>'verification_status'$q$));
  perform pg_temp.t_check('supplier', 'supplier sees requested correction note', 'OK:Upload a cancelled cheque in the FPO name',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select requested_docs_note from public.supplier_profiles where id = auth.uid()$q$));
  perform pg_temp.t_check('supplier', 'supplier uploads replacement bank proof', 'OK:Uploaded',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$with o as (insert into storage.objects (bucket_id, name, owner_id, metadata)
                     values ('supplier-documents', auth.uid()::text || '/bank_proof/2000-cheque.pdf', auth.uid()::text, '{"mimetype":"application/pdf","size":1000}') returning name)
                     select 'Uploaded' from o$q$));
  perform pg_temp.t_check('supplier', 'replacement bank proof record created', 'OK:Uploaded',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$insert into public.supplier_documents (supplier_id, doc_type, file_name, mime_type, file_size_bytes, storage_path)
                     values (auth.uid(), 'bank_proof', 'cheque.pdf', 'application/pdf', 1000, auth.uid()::text || '/bank_proof/2000-cheque.pdf') returning verification_status$q$));
  perform pg_temp.t_check('supplier', 'old bank proof kept as superseded history (2 rows, 1 current)', 'OK:2|1',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select count(*)::text || '|' || count(*) filter (where superseded_at is null)::text from public.supplier_documents where supplier_id = auth.uid() and doc_type = 'bank_proof'$q$));
  perform pg_temp.t_check('supplier', 'supplier resubmits -> PENDING', 'OK:PENDING',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.submit_supplier_application('Uploaded new cheque')->>'verification_status'$q$));
  perform pg_temp.t_check('admin', 'supplier reject requires reason', 'ERR',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select public.admin_review_supplier_application('11111111-0000-4000-8000-000000000003', 'reject', '', null)::text$q$));
  perform pg_temp.t_check('admin', 'admin rejects supplier with reason -> REJECTED', 'OK:REJECTED',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select public.admin_review_supplier_application('11111111-0000-4000-8000-000000000003', 'reject', 'PAN holder does not match organisation', null)->>'verification_status'$q$));
  perform pg_temp.t_check('supplier', 'supplier sees rejection reason', 'OK:PAN holder does not match organisation',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select rejection_reason from public.supplier_profiles where id = auth.uid()$q$));
  perform pg_temp.t_check('supplier', 'rejected supplier corrects details via registration RPC', 'OK:REJECTED',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.register_supplier_onboarding('Test FPO Ltd', 'Farmer Producer Organization', 'Test Supplier', 'p1test.supplier@picklepro.test', '9000000000', '1234', true, 'Test FPO Ltd', 'SBI', '123456789012', 'SBIN0001234', 'Guntur')->>'verification_status'$q$));
  perform pg_temp.t_check('supplier', 'rejected supplier resubmits -> PENDING', 'OK:PENDING',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.submit_supplier_application('Corrected PAN holder')->>'verification_status'$q$));
  perform pg_temp.t_check('admin', 'admin approves supplier -> APPROVED', 'OK:APPROVED',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select public.admin_review_supplier_application('11111111-0000-4000-8000-000000000003', 'approve', 'Verified', null)->>'verification_status'$q$));
  perform pg_temp.t_check('supplier', 'approved supplier passes business gate', 'OK:true',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.is_approved_supplier()::text$q$));
  perform pg_temp.t_check('supplier', 'auth context reports supplier APPROVED', 'OK:APPROVED',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.get_my_auth_context()->>'supplier_status'$q$));
  perform pg_temp.t_check('admin', 'supplier audit trail names the admin on each decision', 'OK:3|3',
    pg_temp.t_as('11111111-0000-4000-8000-000000000004', $q$select count(*)::text || '|' || count(*) filter (where actor_name = 'Test Verification Admin')::text
                     from public.supplier_audit_logs where supplier_id = '11111111-0000-4000-8000-000000000003' and actor_role = 'admin' and to_status is not null$q$));
  perform pg_temp.t_check('security', 'supplier cannot read manufacturer applications', 'OK:0',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select count(*)::text from public.manufacturer_profiles$q$));
  perform pg_temp.t_check('security', 'approved supplier is still not admin', 'OK:false',
    pg_temp.t_as('11111111-0000-4000-8000-000000000003', $q$select public.is_admin()::text$q$));
end;
$t$;

select seq, area, check_name, expected, actual, pass from t_results order by seq;
