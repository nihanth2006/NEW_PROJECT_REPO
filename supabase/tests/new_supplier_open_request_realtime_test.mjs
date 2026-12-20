// Live Realtime test for new_open_requests (published by supabase/new_supplier_04_realtime_and_certificate_policy.sql).
// The approved manufacturer creates one clearly labelled test open request, then cancels it (open requests have
// no DELETE grant by design). The printed id lets an operator remove the test row afterwards.
// Expected: approved supplier receives the INSERT; customer and draft (unapproved) supplier do not (RLS).
//
// Run: TEST_PASSWORD=... SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... node supabase/tests/new_supplier_open_request_realtime_test.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createClient } = require('@supabase/supabase-js');

const U = process.env.SUPABASE_URL;
const K = process.env.SUPABASE_PUBLISHABLE_KEY;
const PW = process.env.TEST_PASSWORD;
if (!U || !K || !PW) { console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or TEST_PASSWORD.'); process.exit(2); }

async function login(email) {
  const r = await fetch(`${U}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: K, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
  const b = await r.json();
  if (!b.access_token) throw new Error(`login failed ${email} ${r.status}`);
  return { t: b.access_token, id: b.user.id };
}
function clientFor(sess) {
  const c = createClient(U, K, { global: { headers: { Authorization: `Bearer ${sess.t}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  c.realtime.setAuth(sess.t);
  return c;
}
function listen(label, sess, sink) {
  const c = clientFor(sess);
  const ch = c.channel(`or-rt-${label}-${Date.now()}`);
  ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'new_open_requests' }, (p) => sink.push(p.new?.ingredient_name));
  const ready = new Promise((res, rej) => ch.subscribe((s) => { if (s === 'SUBSCRIBED') res(); if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') rej(new Error(`${label} ${s}`)); }));
  return { c, ready };
}

const manufacturer = await login('p1test.manufacturer@picklepro.test');
const supplier = await login('p1test.supplier@picklepro.test');      // APPROVED
const draftSupplier = await login('p1test.supplier2@picklepro.test'); // DRAFT
const customer = await login('p1test.customer@picklepro.test');

const got = { supplier: [], draft: [], customer: [] };
const s = listen('supplier', supplier, got.supplier);
const d = listen('draft', draftSupplier, got.draft);
const cu = listen('customer', customer, got.customer);
await Promise.all([s.ready, d.ready, cu.ready]);

const marker = `E2E TEST RT ${Date.now()}`;
const mfg = clientFor(manufacturer);
const { data: created, error: insErr } = await mfg.from('new_open_requests').insert({
  ingredient_name: marker, ingredient_category: 'Spices', required_quantity: 1, unit: 'kg',
  delivery_location: 'E2E test location', additional_instructions: 'Automated Realtime test record; deleted by the test.',
  status: 'open',
}).select('id').single();
if (insErr) { console.error('insert failed:', insErr.message); process.exit(1); }

const deadline = Date.now() + 30000;
while (Date.now() < deadline && !got.supplier.includes(marker)) await new Promise((r) => setTimeout(r, 300));
await new Promise((r) => setTimeout(r, 3000));

const { error: cancelErr } = await mfg.from('new_open_requests').update({ status: 'cancelled' }).eq('id', created.id);

const result = {
  approved_supplier_received: got.supplier.includes(marker),
  draft_supplier_received: got.draft.includes(marker),
  customer_received: got.customer.includes(marker),
  test_request_cancelled: !cancelErr,
  test_request_id: created.id,
};
console.log(JSON.stringify(result));
for (const c of [s.c, d.c, cu.c, mfg]) await c.removeAllChannels();
const ok = result.approved_supplier_received && !result.draft_supplier_received && !result.customer_received && result.test_request_cancelled;
process.exit(ok ? 0 : 1);
