// =============================================================================
// PicklePro Phase 1 · live end-to-end tests over HTTP (Auth, PostgREST, Storage,
// Edge Functions) using only the PUBLIC anon key — exactly what the app ships.
//
//   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=<anon> \
//     node supabase/tests/new_phase1_e2e.mjs            # main suite
//   ... RECOVERY_TOKEN_HASH=<hash> node supabase/tests/new_phase1_e2e.mjs recovery
//
// Prerequisite: run supabase/tests/new_phase1_reset_fixtures.sql first.
// Fixture accounts: p1test.*@picklepro.test (password Phase1Test!234).
// No service-role key is used or needed.
// =============================================================================
import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
if (!URL_ || !ANON) {
  console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY');
  process.exit(2);
}
const PASSWORD = 'Phase1Test!234';
const EMAIL = (n) => `p1test.${n}@picklepro.test`;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

const results = [];
function check(area, name, pass, detail = '') {
  results.push({ area, name, pass: Boolean(pass), detail: String(detail).slice(0, 160) });
}
const errMsg = (r) => r?.error?.message ?? '';

function memoryStorage() {
  const m = new Map();
  return {
    getItem: async (k) => (m.has(k) ? m.get(k) : null),
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
    _map: m,
  };
}

function client(storage = memoryStorage()) {
  return createClient(URL_, ANON, {
    auth: { storage, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function login(name) {
  const sb = client();
  const r = await sb.auth.signInWithPassword({ email: EMAIL(name), password: PASSWORD });
  if (r.error) throw new Error(`login ${name} failed: ${r.error.message}`);
  return { sb, uid: r.data.user.id };
}

async function ctx(sb) {
  const r = await sb.rpc('get_my_auth_context');
  return r.data ?? {};
}

async function uploadDocs(sb, bucket, uid, types, tag) {
  const paths = {};
  for (const t of types) {
    const path = `${uid}/${t}/${Date.now()}-${tag}-${t}.pdf`;
    const r = await sb.storage.from(bucket).upload(path, PDF, { contentType: 'application/pdf' });
    if (r.error) return { error: r.error.message, paths };
    paths[t] = path;
  }
  return { paths };
}

async function invokeAdminFn(sb, body) {
  const r = await sb.functions.invoke('new-admin-verification', { body });
  let status = r.response?.status ?? (r.error ? r.error.context?.status : 200);
  let payload = r.data;
  if (r.error && r.error.context && typeof r.error.context.json === 'function') {
    status = r.error.context.status;
    payload = await r.error.context.json().catch(() => null);
  }
  return { status, payload };
}

// -----------------------------------------------------------------------------
async function mainSuite() {
  // ---------- 1. Customer signup / direct access ----------
  {
    const anon = client();
    const r = await anon.auth.signUp({
      email: 'p1e2e.signup@picklepro.test',
      password: PASSWORD,
      options: { data: { full_name: 'E2E', role: 'super_admin' } },
    });
    // A brand-new signup needs the project mailer (confirmation email). Reserved test
    // domains are refused and the built-in mailer is rate limited, so this is reported
    // as BLOCKED, never silently passed. Account creation itself is covered by the SQL
    // suite (signup trigger) and the fixture logins below.
    check('1 customer signup', 'new account created through the public signup endpoint',
      Boolean(r.data?.user), r.error ? `BLOCKED by mailer: ${r.error.code}` : 'created');
    const weak = await anon.auth.signUp({ email: 'p1e2e.weak@picklepro.test', password: '1' });
    check('1 customer signup', 'weak password / invalid signup rejected', Boolean(weak.error), weak.error?.code);

    const { sb, uid } = await login('customer');
    const c = await ctx(sb);
    check('1 customer signup', 'customer account (created by signup trigger) has only role customer',
      JSON.stringify(c.roles) === '["customer"]' && c.email_confirmed === true, JSON.stringify(c.roles));
    const p = await sb.from('customer_profiles').select('id, role, email').eq('id', uid).single();
    check('1 customer signup', 'customer reads own profile over REST', p.data?.role === 'customer', errMsg(p));
    const others = await sb.from('customer_profiles').select('id').neq('id', uid);
    check('1 customer signup', 'customer sees no other profiles', (others.data ?? []).length === 0, errMsg(others));
    const upd = await sb.from('customer_profiles').update({ full_name: 'Test Customer' }).eq('id', uid).select('full_name').single();
    check('1 customer signup', 'customer updates own profile', upd.data?.full_name === 'Test Customer', errMsg(upd));
  }

  // ---------- 2. Customer login / logout ----------
  {
    const bad = await client().auth.signInWithPassword({ email: EMAIL('customer'), password: 'wrong-password' });
    check('2 login/logout', 'wrong password rejected', bad.error?.code === 'invalid_credentials', bad.error?.code);
    const { sb } = await login('customer');
    const s = await sb.auth.getSession();
    check('2 login/logout', 'login returns a session with access token', Boolean(s.data.session?.access_token));
    const out = await sb.auth.signOut();
    check('2 login/logout', 'signOut succeeds', !out.error, errMsg(out));
    const after = await sb.auth.getSession();
    check('2 login/logout', 'session cleared after signOut', after.data.session === null);
    const rpc = await sb.rpc('get_my_auth_context');
    check('2 login/logout', 'protected RPC refused after logout', Boolean(rpc.error), errMsg(rpc));
  }

  // ---------- 16a. Session persistence & refresh ----------
  {
    const storage = memoryStorage();
    const a = client(storage);
    await a.auth.signInWithPassword({ email: EMAIL('customer'), password: PASSWORD });
    const b = client(storage); // simulates an app restart reading AsyncStorage
    const s = await b.auth.getSession();
    const u = await b.auth.getUser();
    check('16 session', 'session restored from persisted storage after "restart"',
      Boolean(s.data.session) && u.data.user?.email === EMAIL('customer'), errMsg(u));
    const before = s.data.session?.access_token;
    const r = await b.auth.refreshSession();
    check('16 session', 'refresh token issues a new access token',
      Boolean(r.data.session?.access_token) && r.data.session.access_token !== before, errMsg(r));
    const c = await ctx(b);
    check('16 session', 'refreshed session authorizes RPCs', c.user_id === u.data.user?.id);
    const tampered = createClient(URL_, ANON, {
      global: { headers: { Authorization: `Bearer ${before.slice(0, -4)}AAAA` } },
      auth: { persistSession: false },
    });
    const t = await tampered.rpc('get_my_auth_context');
    check('16 session', 'tampered JWT rejected', Boolean(t.error), errMsg(t));
    await b.auth.signOut();
  }

  const admin = await login('admin');
  const attacker = await login('attacker');

  // ---------- 3-5. Manufacturer registration / upload / pending ----------
  const M = await login('manufacturer');
  const MFG_DOCS = ['fssai_certificate', 'business_registration', 'pan_card', 'owner_id_proof'];
  let mPaths = {};
  {
    const ins = await M.sb.from('manufacturer_profiles').insert({
      id: M.uid, full_name: 'Test Manufacturer', business_email: EMAIL('manufacturer'), mobile_number: '9000000000',
      company_name: 'Test Pickles Pvt', business_type: 'Private Limited Company', status: 'APPROVED',
    }).select('status').single();
    check('3 manufacturer registration', 'application created; forged APPROVED forced to DRAFT', ins.data?.status === 'DRAFT', errMsg(ins) || ins.data?.status);
    const reg = await M.sb.rpc('register_manufacturer_role');
    check('3 manufacturer registration', 'register_manufacturer_role RPC', !reg.error, errMsg(reg));
    const c = await ctx(M.sb);
    check('3 manufacturer registration', 'role switched to manufacturer, status DRAFT',
      JSON.stringify(c.roles) === '["manufacturer"]' && c.manufacturer_status === 'DRAFT', JSON.stringify(c));
    const kyc = await M.sb.from('manufacturer_profiles').update({
      fssai_number: '12345678901234', pan_number: 'ABCDE1234F', gstin: '37ABCDE1234F1Z5',
      business_reg_number: 'U15400AP2020PTC000001', city: 'Guntur', state: 'Andhra Pradesh', terms_accepted: true,
    }).eq('id', M.uid).select('id').single();
    check('3 manufacturer registration', 'KYC details saved while DRAFT', !kyc.error, errMsg(kyc));
    const early = await M.sb.rpc('submit_manufacturer_application', { p_note: '' });
    check('3 manufacturer registration', 'submit refused before documents', /Upload required/.test(errMsg(early)), errMsg(early));

    // 4. Upload
    const up = await uploadDocs(M.sb, 'manufacturer-documents', M.uid, MFG_DOCS, 'v1');
    mPaths = up.paths;
    check('4 manufacturer upload', 'uploads FSSAI/registration/PAN/ID to private bucket', !up.error && Object.keys(mPaths).length === 4, up.error);
    const foreign = await M.sb.storage.from('manufacturer-documents').upload(`${attacker.uid}/pan_card/x.pdf`, PDF, { contentType: 'application/pdf' });
    check('4 manufacturer upload', 'upload into another user folder refused', Boolean(foreign.error), errMsg(foreign));
    const exe = await M.sb.storage.from('manufacturer-documents').upload(`${M.uid}/other/x.exe`, PDF, { contentType: 'application/x-msdownload' });
    check('4 manufacturer upload', 'disallowed MIME type refused by bucket', Boolean(exe.error), errMsg(exe));
    const pub = await fetch(`${URL_}/storage/v1/object/public/manufacturer-documents/${mPaths.pan_card}`);
    check('4 manufacturer upload', 'bucket is private (public URL denied)', pub.status >= 400, pub.status);
    const rows = await M.sb.from('manufacturer_documents').insert(MFG_DOCS.map((t) => ({
      manufacturer_id: M.uid, doc_type: t, file_name: `${t}.pdf`, mime_type: 'application/pdf', file_size_bytes: PDF.length,
      storage_path: mPaths[t], verification_status: 'Verified',
    }))).select('verification_status');
    check('4 manufacturer upload', 'document records saved; forged Verified reset to Uploaded',
      rows.data?.length === 4 && rows.data.every((r) => r.verification_status === 'Uploaded'), errMsg(rows));
    const own = await M.sb.storage.from('manufacturer-documents').createSignedUrl(mPaths.pan_card, 60);
    check('4 manufacturer upload', 'owner can open own document via signed URL', Boolean(own.data?.signedUrl), errMsg(own));
    const sub = await M.sb.rpc('submit_manufacturer_application', { p_note: 'E2E submit' });
    check('4 manufacturer upload', 'submit -> PENDING', sub.data?.status === 'PENDING', errMsg(sub));

    // 5. Pending restrictions
    const c2 = await ctx(M.sb);
    check('5 manufacturer pending', 'auth context reports PENDING', c2.manufacturer_status === 'PENDING');
    const gate = await M.sb.rpc('is_approved_manufacturer');
    check('5 manufacturer pending', 'business gate is_approved_manufacturer = false', gate.data === false, errMsg(gate));
    const lock = await M.sb.from('manufacturer_profiles').update({ fssai_number: '99999999999999' }).eq('id', M.uid).select('id');
    check('5 manufacturer pending', 'KYC edits locked while PENDING', Boolean(lock.error), errMsg(lock));
    const self = await M.sb.from('manufacturer_profiles').update({ status: 'APPROVED' }).eq('id', M.uid).select('status');
    check('5 manufacturer pending', 'cannot self-approve via REST', Boolean(self.error), errMsg(self));
    const selfRpc = await M.sb.rpc('admin_review_manufacturer_application', { p_manufacturer_id: M.uid, p_action: 'approve', p_note: '', p_admin_notes: null });
    check('5 manufacturer pending', 'cannot self-approve via admin RPC', Boolean(selfRpc.error), errMsg(selfRpc));
    const upPending = await M.sb.storage.from('manufacturer-documents').upload(`${M.uid}/gst_certificate/late.pdf`, PDF, { contentType: 'application/pdf' });
    check('5 manufacturer pending', 'uploads locked while PENDING', Boolean(upPending.error), errMsg(upPending));
  }

  // ---------- 6-8. Admin manufacturer review / rejection / approval ----------
  {
    const list = await admin.sb.from('manufacturer_profiles').select('id, status').in('status', ['PENDING']);
    check('6 admin manufacturer review', 'admin lists pending manufacturer applications', (list.data ?? []).some((r) => r.id === M.uid), errMsg(list));
    const docs = await admin.sb.from('manufacturer_documents').select('id, doc_type, storage_path').eq('manufacturer_id', M.uid).is('superseded_at', null);
    check('6 admin manufacturer review', 'admin reads applicant document records', docs.data?.length === 4, errMsg(docs));
    const signed = await admin.sb.storage.from('manufacturer-documents').createSignedUrl(mPaths.fssai_certificate, 120);
    const body = signed.data?.signedUrl ? Buffer.from(await (await fetch(signed.data.signedUrl)).arrayBuffer()) : null;
    check('6 admin manufacturer review', 'admin opens document via short-lived signed URL (bytes match)', body && body.equals(PDF), errMsg(signed));
    const rv = await admin.sb.rpc('admin_review_manufacturer_application', { p_manufacturer_id: M.uid, p_action: 'start_review', p_note: '', p_admin_notes: 'E2E' });
    check('6 admin manufacturer review', 'start_review -> UNDER_REVIEW', rv.data?.status === 'UNDER_REVIEW', errMsg(rv));
    const byType = Object.fromEntries((docs.data ?? []).map((d) => [d.doc_type, d.id]));
    const okDoc = await admin.sb.rpc('admin_set_manufacturer_document_status', { p_document_id: byType.fssai_certificate, p_status: 'Verified', p_note: 'FSSAI valid' });
    check('6 admin manufacturer review', 'admin verifies FSSAI document', okDoc.data?.verification_status === 'Verified', errMsg(okDoc));
    const flag = await admin.sb.rpc('admin_set_manufacturer_document_status', { p_document_id: byType.pan_card, p_status: 'Needs Resubmission', p_note: 'PAN blurred' });
    check('6 admin manufacturer review', 'admin flags PAN Needs Resubmission', flag.data?.verification_status === 'Needs Resubmission', errMsg(flag));
    const appr = await admin.sb.rpc('admin_review_manufacturer_application', { p_manufacturer_id: M.uid, p_action: 'approve', p_note: '', p_admin_notes: null });
    check('6 admin manufacturer review', 'approve blocked while a document is flagged', Boolean(appr.error), errMsg(appr));
    const rd = await admin.sb.rpc('admin_review_manufacturer_application', { p_manufacturer_id: M.uid, p_action: 'request_docs', p_note: 'Upload a clear PAN scan', p_admin_notes: null });
    check('8 manufacturer rejection/resubmission', 'request corrections -> RESUBMISSION_REQUIRED', rd.data?.status === 'RESUBMISSION_REQUIRED', errMsg(rd));

    const mine = await M.sb.from('manufacturer_profiles').select('status, requested_docs_note').eq('id', M.uid).single();
    check('8 manufacturer rejection/resubmission', 'applicant sees correction note', mine.data?.requested_docs_note === 'Upload a clear PAN scan', errMsg(mine));
    const rep = await uploadDocs(M.sb, 'manufacturer-documents', M.uid, ['pan_card'], 'v2');
    const repRow = await M.sb.from('manufacturer_documents').insert({
      manufacturer_id: M.uid, doc_type: 'pan_card', file_name: 'pan-v2.pdf', mime_type: 'application/pdf', file_size_bytes: PDF.length, storage_path: rep.paths.pan_card,
    }).select('id').single();
    check('8 manufacturer rejection/resubmission', 'replacement document uploaded', !rep.error && !repRow.error, rep.error || errMsg(repRow));
    const hist = await M.sb.from('manufacturer_documents').select('id, superseded_at').eq('manufacturer_id', M.uid).eq('doc_type', 'pan_card');
    check('8 manufacturer rejection/resubmission', 'old document kept as history (superseded)', hist.data?.length === 2 && hist.data.filter((d) => !d.superseded_at).length === 1, errMsg(hist));
    const resub = await M.sb.rpc('submit_manufacturer_application', { p_note: 'Replaced PAN' });
    check('8 manufacturer rejection/resubmission', 'resubmit -> PENDING', resub.data?.status === 'PENDING', errMsg(resub));
    const noReason = await admin.sb.rpc('admin_review_manufacturer_application', { p_manufacturer_id: M.uid, p_action: 'reject', p_note: ' ', p_admin_notes: null });
    check('8 manufacturer rejection/resubmission', 'reject without reason refused', Boolean(noReason.error), errMsg(noReason));
    const rej = await admin.sb.rpc('admin_review_manufacturer_application', { p_manufacturer_id: M.uid, p_action: 'reject', p_note: 'Factory address mismatch', p_admin_notes: null });
    check('8 manufacturer rejection/resubmission', 'reject with reason -> REJECTED', rej.data?.status === 'REJECTED', errMsg(rej));
    const seen = await M.sb.from('manufacturer_profiles').select('rejection_reason').eq('id', M.uid).single();
    check('8 manufacturer rejection/resubmission', 'applicant sees rejection reason', seen.data?.rejection_reason === 'Factory address mismatch', errMsg(seen));
    const fix = await M.sb.from('manufacturer_profiles').update({ manufacturing_unit_address: 'Plot 7, Guntur' }).eq('id', M.uid).select('id');
    check('8 manufacturer rejection/resubmission', 'rejected applicant can correct details', !fix.error, errMsg(fix));
    const resub2 = await M.sb.rpc('submit_manufacturer_application', { p_note: 'Corrected' });
    check('8 manufacturer rejection/resubmission', 'resubmit after rejection -> PENDING', resub2.data?.status === 'PENDING', errMsg(resub2));

    // 7. Approval
    const ok = await admin.sb.rpc('admin_review_manufacturer_application', { p_manufacturer_id: M.uid, p_action: 'approve', p_note: 'All verified', p_admin_notes: null });
    check('7 manufacturer approval', 'admin approves -> APPROVED', ok.data?.status === 'APPROVED', errMsg(ok));
    const c = await ctx(M.sb);
    check('7 manufacturer approval', 'manufacturer auth context APPROVED (dashboard unlocked)', c.manufacturer_status === 'APPROVED');
    const gate = await M.sb.rpc('is_approved_manufacturer');
    check('7 manufacturer approval', 'business gate is_approved_manufacturer = true', gate.data === true, errMsg(gate));
    const audit = await M.sb.from('manufacturer_audit_logs').select('actor_role, actor_name, actor_user_id, to_status').eq('manufacturer_id', M.uid).not('to_status', 'is', null).eq('actor_role', 'admin');
    check('7 manufacturer approval', 'audit history names the deciding admin on every decision',
      (audit.data ?? []).length >= 4 && audit.data.every((a) => a.actor_user_id === admin.uid && a.actor_name), errMsg(audit));
    const notes = await M.sb.from('notifications').select('id').eq('user_id', M.uid);
    check('7 manufacturer approval', 'applicant received in-app notifications', (notes.data ?? []).length >= 4, errMsg(notes));
  }

  // ---------- 9-11. Supplier registration / upload / pending ----------
  const S = await login('supplier');
  const S2 = await login('supplier2');
  const SUP_DOCS = ['pan_card', 'bank_proof', 'business_registration', 'gst_certificate'];
  let sPaths = {};
  {
    const direct = await S.sb.from('supplier_profiles').insert({ id: S.uid, org_name: 'Direct', verification_status: 'APPROVED' });
    check('9 supplier registration', 'direct profile insert refused (RPC only)', Boolean(direct.error), errMsg(direct));
    const args = {
      p_org_name: 'Test FPO', p_supplier_type: 'Farmer Producer Organization', p_contact_person: 'Test Supplier',
      p_email: EMAIL('supplier'), p_mobile: '9000000000', p_aadhaar_last4: '1234', p_aadhaar_verified: true,
      p_account_holder_name: 'Test FPO', p_bank_name: 'SBI', p_account_number: '123456789012', p_ifsc_code: 'SBIN0001234', p_branch_name: 'Guntur',
    };
    const badIfsc = await S.sb.rpc('register_supplier_onboarding', { ...args, p_ifsc_code: 'BAD' });
    check('9 supplier registration', 'invalid IFSC rejected server-side', Boolean(badIfsc.error), errMsg(badIfsc));
    const reg = await S.sb.rpc('register_supplier_onboarding', args);
    check('9 supplier registration', 'register_supplier_onboarding -> DRAFT', reg.data?.verification_status === 'DRAFT', errMsg(reg));
    const c = await ctx(S.sb);
    check('9 supplier registration', 'role switched to supplier', JSON.stringify(c.roles) === '["supplier"]' && c.supplier_status === 'DRAFT', JSON.stringify(c));
    const det = await S.sb.from('supplier_profiles').update({ gstin: '37ABCDE1234F1Z5', pan_number: 'ABCDE1234F' }).eq('id', S.uid).select('id');
    check('9 supplier registration', 'GSTIN/PAN saved while DRAFT', !det.error, errMsg(det));
    const reg2 = await S2.sb.rpc('register_supplier_onboarding', { ...args, p_org_name: 'Second FPO', p_email: EMAIL('supplier2') });
    check('9 supplier registration', 'second supplier registers independently', reg2.data?.verification_status === 'DRAFT', errMsg(reg2));

    const up = await uploadDocs(S.sb, 'supplier-documents', S.uid, SUP_DOCS, 'v1');
    sPaths = up.paths;
    check('10 supplier upload', 'uploads PAN/bank/registration/GST to private bucket', !up.error && Object.keys(sPaths).length === 4, up.error);
    const foreign = await S.sb.storage.from('supplier-documents').upload(`${S2.uid}/pan_card/x.pdf`, PDF, { contentType: 'application/pdf' });
    check('10 supplier upload', 'upload into another supplier folder refused', Boolean(foreign.error), errMsg(foreign));
    const rows = await S.sb.from('supplier_documents').insert(SUP_DOCS.map((t) => ({
      supplier_id: S.uid, doc_type: t, file_name: `${t}.pdf`, mime_type: 'application/pdf', file_size_bytes: PDF.length, storage_path: sPaths[t],
    }))).select('verification_status');
    check('10 supplier upload', 'document records saved as Uploaded', rows.data?.length === 4 && rows.data.every((r) => r.verification_status === 'Uploaded'), errMsg(rows));
    const sub = await S.sb.rpc('submit_supplier_application', { p_note: '' });
    check('10 supplier upload', 'submit -> PENDING', sub.data?.verification_status === 'PENDING', errMsg(sub));

    const gate = await S.sb.rpc('is_approved_supplier');
    check('11 supplier pending', 'business gate is_approved_supplier = false', gate.data === false, errMsg(gate));
    const lock = await S.sb.from('supplier_profiles').update({ account_number: '999999999999' }).eq('id', S.uid).select('id');
    check('11 supplier pending', 'bank details locked while PENDING', Boolean(lock.error), errMsg(lock));
    const self = await S.sb.from('supplier_profiles').update({ verification_status: 'APPROVED' }).eq('id', S.uid).select('id');
    check('11 supplier pending', 'cannot self-approve via REST', Boolean(self.error), errMsg(self));
    const selfRpc = await S.sb.rpc('admin_review_supplier_application', { p_supplier_id: S.uid, p_action: 'approve', p_note: '', p_admin_notes: null });
    check('11 supplier pending', 'cannot self-approve via admin RPC', Boolean(selfRpc.error), errMsg(selfRpc));
    const s2read = await S2.sb.from('supplier_documents').select('id').eq('supplier_id', S.uid);
    check('11 supplier pending', 'other supplier cannot list this supplier\'s documents', (s2read.data ?? []).length === 0, errMsg(s2read));
    const s2sign = await S2.sb.storage.from('supplier-documents').createSignedUrl(sPaths.pan_card, 60);
    check('11 supplier pending', 'other supplier cannot sign this supplier\'s file', Boolean(s2sign.error), errMsg(s2sign));
    const s2dl = await S2.sb.storage.from('supplier-documents').download(sPaths.pan_card);
    check('11 supplier pending', 'other supplier cannot download this supplier\'s file', Boolean(s2dl.error));
  }

  // ---------- 12-14. Admin supplier review / approval / rejection ----------
  {
    const list = await admin.sb.from('supplier_profiles').select('id, verification_status').in('verification_status', ['PENDING']);
    check('12 admin supplier review', 'admin lists pending supplier applications', (list.data ?? []).some((r) => r.id === S.uid), errMsg(list));
    const signed = await admin.sb.storage.from('supplier-documents').createSignedUrl(sPaths.gst_certificate, 120);
    const body = signed.data?.signedUrl ? Buffer.from(await (await fetch(signed.data.signedUrl)).arrayBuffer()) : null;
    check('12 admin supplier review', 'admin opens supplier GST document via signed URL', body && body.equals(PDF), errMsg(signed));
    const docs = await admin.sb.from('supplier_documents').select('id, doc_type').eq('supplier_id', S.uid).is('superseded_at', null);
    const byType = Object.fromEntries((docs.data ?? []).map((d) => [d.doc_type, d.id]));
    const ok = await admin.sb.rpc('admin_set_supplier_document_status', { p_document_id: byType.gst_certificate, p_status: 'Verified', p_note: 'GSTIN active' });
    check('12 admin supplier review', 'admin verifies GST certificate', ok.data?.verification_status === 'Verified', errMsg(ok));
    const flag = await admin.sb.rpc('admin_set_supplier_document_status', { p_document_id: byType.bank_proof, p_status: 'Needs Resubmission', p_note: 'Cheque name mismatch' });
    check('12 admin supplier review', 'admin flags bank proof', flag.data?.verification_status === 'Needs Resubmission', errMsg(flag));
    const rd = await admin.sb.rpc('admin_review_supplier_application', { p_supplier_id: S.uid, p_action: 'request_docs', p_note: 'Upload cheque in FPO name', p_admin_notes: null });
    check('14 supplier rejection/resubmission', 'request corrections -> RESUBMISSION_REQUIRED', rd.data?.verification_status === 'RESUBMISSION_REQUIRED', errMsg(rd));
    const seen = await S.sb.from('supplier_profiles').select('requested_docs_note').eq('id', S.uid).single();
    check('14 supplier rejection/resubmission', 'supplier sees correction note', seen.data?.requested_docs_note === 'Upload cheque in FPO name', errMsg(seen));
    const rep = await uploadDocs(S.sb, 'supplier-documents', S.uid, ['bank_proof'], 'v2');
    const repRow = await S.sb.from('supplier_documents').insert({
      supplier_id: S.uid, doc_type: 'bank_proof', file_name: 'cheque.pdf', mime_type: 'application/pdf', file_size_bytes: PDF.length, storage_path: rep.paths.bank_proof,
    }).select('id').single();
    check('14 supplier rejection/resubmission', 'replacement bank proof uploaded', !rep.error && !repRow.error, rep.error || errMsg(repRow));
    const resub = await S.sb.rpc('submit_supplier_application', { p_note: 'New cheque' });
    check('14 supplier rejection/resubmission', 'resubmit -> PENDING', resub.data?.verification_status === 'PENDING', errMsg(resub));
    const rej = await admin.sb.rpc('admin_review_supplier_application', { p_supplier_id: S.uid, p_action: 'reject', p_note: 'PAN holder mismatch', p_admin_notes: null });
    check('14 supplier rejection/resubmission', 'reject with reason -> REJECTED', rej.data?.verification_status === 'REJECTED', errMsg(rej));
    const reason = await S.sb.from('supplier_profiles').select('rejection_reason').eq('id', S.uid).single();
    check('14 supplier rejection/resubmission', 'supplier sees rejection reason', reason.data?.rejection_reason === 'PAN holder mismatch', errMsg(reason));
    const resub2 = await S.sb.rpc('submit_supplier_application', { p_note: 'Corrected' });
    check('14 supplier rejection/resubmission', 'resubmit after rejection -> PENDING', resub2.data?.verification_status === 'PENDING', errMsg(resub2));
    const appr = await admin.sb.rpc('admin_review_supplier_application', { p_supplier_id: S.uid, p_action: 'approve', p_note: 'Verified', p_admin_notes: null });
    check('13 supplier approval', 'admin approves -> APPROVED', appr.data?.verification_status === 'APPROVED', errMsg(appr));
    const c = await ctx(S.sb);
    check('13 supplier approval', 'supplier auth context APPROVED (workspace unlocked)', c.supplier_status === 'APPROVED');
    const gate = await S.sb.rpc('is_approved_supplier');
    check('13 supplier approval', 'business gate is_approved_supplier = true', gate.data === true, errMsg(gate));
    const audit = await S.sb.from('supplier_audit_logs').select('actor_user_id, actor_name').eq('supplier_id', S.uid).eq('actor_role', 'admin').not('to_status', 'is', null);
    check('13 supplier approval', 'audit history names the deciding admin', (audit.data ?? []).length >= 3 && audit.data.every((a) => a.actor_user_id === admin.uid && a.actor_name), errMsg(audit));
  }

  // ---------- 15. Unauthorized role / document access ----------
  {
    const X = attacker;
    const role = await X.sb.from('customer_profiles').update({ role: 'super_admin' }).eq('id', X.uid).select('role');
    check('15 security', 'user cannot change own profile role', Boolean(role.error), errMsg(role));
    const grant = await X.sb.from('platform_user_roles').insert({ user_id: X.uid, role_id: 'super_admin' });
    check('15 security', 'user cannot insert a role row', Boolean(grant.error), errMsg(grant));
    const meta = await X.sb.auth.updateUser({ data: { role: 'super_admin', is_admin: true } });
    const c = await ctx(X.sb);
    check('15 security', 'editing auth user_metadata.role does not grant admin', !c.is_super_admin && !c.is_verification_admin && JSON.stringify(c.roles) === '["customer"]', errMsg(meta));
    const grantFn = await X.sb.rpc('new_grant_role', { p_user_id: X.uid, p_role: 'super_admin', p_granted_by: null });
    check('15 security', 'internal grant function not callable', Boolean(grantFn.error), errMsg(grantFn));
    const review = await X.sb.rpc('admin_review_supplier_application', { p_supplier_id: S2.uid, p_action: 'approve', p_note: '', p_admin_notes: null });
    check('15 security', 'customer cannot run admin review', Boolean(review.error), errMsg(review));
    const mDocs = await X.sb.from('manufacturer_documents').select('id');
    const sDocs = await X.sb.from('supplier_documents').select('id');
    const bank = await X.sb.from('manufacturer_bank_details').select('manufacturer_id');
    check('15 security', 'customer sees no business documents or bank details',
      (mDocs.data ?? []).length + (sDocs.data ?? []).length + (bank.data ?? []).length === 0);
    const list = await X.sb.storage.from('manufacturer-documents').list(M.uid);
    check('15 security', 'customer cannot list another business\'s storage folder', (list.data ?? []).length === 0, errMsg(list));
    const sign = await X.sb.storage.from('manufacturer-documents').createSignedUrl(mPaths.pan_card, 60);
    check('15 security', 'customer cannot sign another business\'s document', Boolean(sign.error), errMsg(sign));
    const mSup = await M.sb.storage.from('supplier-documents').createSignedUrl(sPaths.pan_card, 60);
    check('15 security', 'manufacturer cannot sign a supplier\'s document', Boolean(mSup.error), errMsg(mSup));
    const mNotify = await X.sb.from('notifications').insert({ user_id: M.uid, title: 'You are approved' });
    check('15 security', 'user cannot forge notifications', Boolean(mNotify.error), errMsg(mNotify));
    const anonRest = await client().from('supplier_profiles').select('id');
    check('15 security', 'anonymous REST read of supplier profiles refused', Boolean(anonRest.error) || (anonRest.data ?? []).length === 0, errMsg(anonRest));
    const mgr = await M.sb.rpc('admin_review_supplier_application', { p_supplier_id: S2.uid, p_action: 'approve', p_note: '', p_admin_notes: null });
    check('15 security', 'approved manufacturer cannot review suppliers', Boolean(mgr.error), errMsg(mgr));

    // Edge Function: Super Admin only
    const anonFn = await fetch(`${URL_}/functions/v1/new-admin-verification`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON }, body: JSON.stringify({ action: 'list' }),
    });
    check('15 security', 'admin Edge Function rejects anonymous calls', anonFn.status === 401, anonFn.status);
    const cust = await invokeAdminFn(X.sb, { action: 'list' });
    check('15 security', 'admin Edge Function rejects customer', cust.status === 403, cust.status);
    const vAdm = await invokeAdminFn(admin.sb, { action: 'invite', email: EMAIL('attacker'), fullName: 'Escalate' });
    check('15 security', 'Verification Admin cannot appoint admins (Super Admin only)', vAdm.status === 403, vAdm.status);
    const mfn = await invokeAdminFn(M.sb, { action: 'list' });
    check('15 security', 'admin Edge Function rejects manufacturer', mfn.status === 403, mfn.status);

    const SA = await login('superadmin');
    const lst = await invokeAdminFn(SA.sb, { action: 'list' });
    check('15 security', 'Super Admin lists administrators', lst.status === 200 && (lst.payload?.admins ?? []).some((a) => a.isSuperAdmin), lst.status);
    const bizInvite = await invokeAdminFn(SA.sb, { action: 'invite', email: EMAIL('manufacturer'), fullName: 'Biz' });
    check('15 security', 'business accounts cannot be made admins', bizInvite.status === 409, bizInvite.status);
    const inv = await invokeAdminFn(SA.sb, { action: 'invite', email: EMAIL('attacker'), fullName: 'Staff Reviewer' });
    const promoted = await ctx(X.sb);
    check('15 security', 'Super Admin grants Verification Admin to a staff account', inv.status === 200 && promoted.is_verification_admin === true, `${inv.status} ${inv.payload?.error ?? ''}`);
    const rvk = await invokeAdminFn(SA.sb, { action: 'revoke', userId: X.uid });
    const demoted = await ctx(X.sb);
    check('15 security', 'Super Admin revokes Verification Admin', rvk.status === 200 && demoted.is_verification_admin === false && JSON.stringify(demoted.roles) === '["customer"]', rvk.status);
    const selfRv = await invokeAdminFn(SA.sb, { action: 'revoke', userId: SA.uid });
    check('15 security', 'Super Admin cannot revoke self', selfRv.status === 403, selfRv.status);
    const aud = await SA.sb.from('new_admin_action_audit_logs').select('action').order('created_at', { ascending: false }).limit(20);
    const acts = (aud.data ?? []).map((a) => a.action);
    check('15 security', 'admin actions and denials are audit-logged', acts.includes('grant_verification_admin') && acts.includes('revoke_verification_admin') && acts.includes('denied'), acts.join(','));
    const audX = await X.sb.from('new_admin_action_audit_logs').select('id');
    check('15 security', 'non-super-admin cannot read admin audit log', (audX.data ?? []).length === 0, errMsg(audX));
  }

  // ---------- 16b. Password recovery request ----------
  {
    const r = await client().auth.resetPasswordForEmail(EMAIL('customer'), { redirectTo: 'http://localhost:8081/reset-password' });
    check('16 password recovery', 'recovery email dispatched by resetPasswordForEmail',
      !r.error, r.error ? `BLOCKED by mailer: ${r.error.code}` : 'accepted');
  }
}

async function recoverySuite() {
  const tokenHash = process.env.RECOVERY_TOKEN_HASH;
  const NEW_PW = 'Phase1Reset!567';
  const sb = client();
  const v = await sb.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
  check('16 password recovery', 'recovery link token (token_hash) verified -> recovery session', Boolean(v.data?.session), errMsg(v));
  const u = await sb.auth.updateUser({ password: NEW_PW });
  check('16 password recovery', 'new password set during recovery session', !u.error, errMsg(u));
  const reuse = await client().auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
  check('16 password recovery', 'recovery token is single-use', Boolean(reuse.error), errMsg(reuse));
  const oldPw = await client().auth.signInWithPassword({ email: EMAIL('customer'), password: PASSWORD });
  check('16 password recovery', 'old password no longer works', Boolean(oldPw.error), oldPw.error?.code);
  const s2 = client();
  const newPw = await s2.auth.signInWithPassword({ email: EMAIL('customer'), password: NEW_PW });
  check('16 password recovery', 'login with new password works', !newPw.error, errMsg(newPw));
  const back = await s2.auth.updateUser({ password: PASSWORD });
  check('16 password recovery', 'password restored for fixture reuse', !back.error, errMsg(back));
}

const mode = process.argv[2] ?? 'main';
try {
  if (mode === 'recovery') await recoverySuite();
  else await mainSuite();
} catch (e) {
  check('runner', 'suite crashed', false, e?.stack ?? e);
}
let area = '';
for (const r of results) {
  if (r.area !== area) console.log(`\n## ${(area = r.area)}`);
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  [${r.detail}]` : ''}`);
}
const failed = results.filter((r) => !r.pass).length;
console.log(`\nTOTAL ${results.length}  PASS ${results.length - failed}  FAIL ${failed}`);
process.exit(failed ? 1 : 0);
