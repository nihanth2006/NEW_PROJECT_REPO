// Live Storage test: quality certificates in the PRIVATE supplier-documents bucket.
// Verifies supabase/new_supplier_04_realtime_and_certificate_policy.sql (part B).
// Uses real test accounts and the publishable key only. Prints the created object path so it can be removed
// afterwards (the bucket has no client delete policy by design).
//
// Run: TEST_PASSWORD=... SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... node supabase/tests/new_supplier_certificate_storage_test.mjs

const U = process.env.SUPABASE_URL;
const K = process.env.SUPABASE_PUBLISHABLE_KEY;
const PW = process.env.TEST_PASSWORD;
if (!U || !K || !PW) { console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or TEST_PASSWORD.'); process.exit(2); }

let passed = 0; let failed = 0; const lines = [];
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; lines.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

async function login(email) {
  const r = await fetch(`${U}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: K, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const b = await r.json();
  if (!b.access_token) throw new Error(`login failed ${email} ${r.status}`);
  return { t: b.access_token, id: b.user.id };
}
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
const upload = (sess, path) => fetch(`${U}/storage/v1/object/supplier-documents/${path}`, {
  method: 'POST', headers: { apikey: K, Authorization: `Bearer ${sess.t}`, 'Content-Type': 'application/pdf', 'x-upsert': 'false' }, body: pdf,
});
const download = (token, path) => fetch(`${U}/storage/v1/object/authenticated/supplier-documents/${path}`, {
  headers: { apikey: K, Authorization: `Bearer ${token}` },
});

const supplier = await login('p1test.supplier@picklepro.test');      // APPROVED
const supplier2 = await login('p1test.supplier2@picklepro.test');    // another supplier
const manufacturer = await login('p1test.manufacturer@picklepro.test');
const customer = await login('p1test.customer@picklepro.test');

const certPath = `${supplier.id}/quality-certificates/E2E-TEST-cert-${Date.now()}.pdf`;

// 1. Approved supplier uploads own certificate (blocked before this migration: application not editable).
const up = await upload(supplier, certPath);
check('approved supplier uploads own certificate', up.status === 200, `status ${up.status}`);

// 2. Owner can create a short-lived signed URL and fetch the file through it.
const sign = await fetch(`${U}/storage/v1/object/sign/supplier-documents/${certPath}`, {
  method: 'POST', headers: { apikey: K, Authorization: `Bearer ${supplier.t}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 600 }),
});
const signBody = await sign.json().catch(() => ({}));
check('owner creates signed URL', sign.status === 200 && !!signBody.signedURL, `status ${sign.status}`);
if (signBody.signedURL) {
  const viaSigned = await fetch(`${U}/storage/v1${signBody.signedURL}`);
  check('signed URL serves the certificate', viaSigned.status === 200, `status ${viaSigned.status}`);
}

// 3. No public URL: the bucket is private.
const pub = await fetch(`${U}/storage/v1/object/public/supplier-documents/${certPath}`);
check('public URL does not serve the certificate', pub.status >= 400, `status ${pub.status}`);

// 4. Other roles cannot read the certificate.
check('another supplier cannot read the certificate', (await download(supplier2.t, certPath)).status >= 400);
check('manufacturer cannot read the certificate', (await download(manufacturer.t, certPath)).status >= 400);
check('anonymous caller cannot read the certificate', (await download(K, certPath)).status >= 400);

// 5. Approved supplier cannot write into another supplier's folder.
const cross = await upload(supplier, `${supplier2.id}/quality-certificates/E2E-TEST-cross-${Date.now()}.pdf`);
check('supplier cannot write into another supplier folder', cross.status >= 400, `status ${cross.status}`);

// 6. Customer cannot upload certificates.
const cust = await upload(customer, `${customer.id}/quality-certificates/E2E-TEST-cust-${Date.now()}.pdf`);
check('customer cannot upload a certificate', cust.status >= 400, `status ${cust.status}`);

console.log(lines.join('\n'));
console.log(`CREATED_OBJECT ${up.status === 200 ? certPath : 'none'}`);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
