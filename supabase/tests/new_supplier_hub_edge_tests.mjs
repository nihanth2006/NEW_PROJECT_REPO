// Live authenticated tests for the `new-supplier-hub` Edge Function.
// Uses real test accounts (password from TEST_PASSWORD env var, never stored in this file)
// and the project's PUBLISHABLE key only. Read-only actions are used; no business records are written.
//
// Run: TEST_PASSWORD=... SUPABASE_URL=https://<ref>.supabase.co SUPABASE_PUBLISHABLE_KEY=sb_publishable_... node supabase/tests/new_supplier_hub_edge_tests.mjs

const URL_BASE = process.env.SUPABASE_URL;
const PUB_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const PASSWORD = process.env.TEST_PASSWORD;
if (!URL_BASE || !PUB_KEY || !PASSWORD) {
  console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or TEST_PASSWORD.');
  process.exit(2);
}

const ACCOUNTS = {
  supplier: 'p1test.supplier@picklepro.test',
  pendingSupplier: 'p1test.supplier2@picklepro.test', // verification DRAFT: must not operate
  customer: 'p1test.customer@picklepro.test',
  manufacturer: 'p1test.manufacturer@picklepro.test',
};

let passed = 0;
let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  if (ok) passed += 1; else failed += 1;
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function signIn(email) {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: PUB_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = await res.json();
  if (!res.ok || !body.access_token) throw new Error(`sign-in failed for ${email}: ${res.status}`);
  return body.access_token;
}

async function callHub(token, payload) {
  const res = await fetch(`${URL_BASE}/functions/v1/new-supplier-hub`, {
    method: 'POST',
    headers: {
      apikey: PUB_KEY,
      Authorization: `Bearer ${token ?? PUB_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body };
}

const tokens = {};
for (const [role, email] of Object.entries(ACCOUNTS)) {
  tokens[role] = await signIn(email);
}

// 1. Approved supplier reads its dashboard through the Edge Function.
{
  const r = await callHub(tokens.supplier, { action: 'supplier_dashboard' });
  check('approved supplier: supplier_dashboard returns 200', r.status === 200, `status ${r.status}`);
  check('approved supplier: response ok flag', r.body?.ok === true, JSON.stringify(r.body).slice(0, 120));
}

// 2. Approved supplier lists its godowns (owner-scoped).
{
  const r = await callHub(tokens.supplier, { action: 'list_godowns' });
  check('approved supplier: list_godowns returns 200', r.status === 200, `status ${r.status}`);
}

// 3. No session: request must be rejected by the gateway / function.
{
  const r = await callHub(null, { action: 'supplier_dashboard' });
  check('no session: rejected (401/403)', r.status === 401 || r.status === 403, `status ${r.status}`);
}

// 4. Customer (not a supplier) must not reach supplier operations.
{
  const r = await callHub(tokens.customer, { action: 'supplier_dashboard' });
  check('customer: supplier_dashboard refused', r.status >= 400 || r.body?.ok === false, `status ${r.status}`);
}

// 5. Manufacturer must not create supplier godowns.
{
  const r = await callHub(tokens.manufacturer, { action: 'create_godown', godownName: 'E2E TEST should-fail' });
  check('manufacturer: create_godown refused', r.status >= 400 || r.body?.ok === false, `status ${r.status}`);
}

// 6. Pending (DRAFT) supplier must not create operational records.
{
  const r = await callHub(tokens.pendingSupplier, { action: 'create_godown', godownName: 'E2E TEST pending should-fail' });
  check('pending supplier: create_godown refused', r.status >= 400 || r.body?.ok === false, `status ${r.status} ${JSON.stringify(r.body ?? {}).slice(0, 120)}`);
}

// 7. Unknown action is rejected, not silently ignored.
{
  const r = await callHub(tokens.supplier, { action: 'definitely_not_an_action' });
  check('unknown action: rejected', r.status >= 400 || r.body?.ok === false, `status ${r.status}`);
}

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
