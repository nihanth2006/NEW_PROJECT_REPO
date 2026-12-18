// PicklePro · concurrency check against live Supabase: N parallel COD orders for a product with only K jars.
// Exactly K must succeed (stock reservation is transactional); the rest must fail cleanly, no partial orders.
// Fixture accounts only. Successful test orders are cancelled afterwards (stock released), then stock → 0,
// mapping removed; run new_customer_e2e_cleanup.sql to restore the maker label.
import { createClient } from '@supabase/supabase-js';
const URL_ = process.env.SUPABASE_URL, ANON = process.env.SUPABASE_ANON_KEY;
const P = 'prod-avakaya', SIZE = '500 g', MFG = '11111111-0000-4000-8000-000000000002', K = 3, N = 6;
const RUN = Date.now().toString(36);
async function login(n) {
  const sb = createClient(URL_, ANON, { auth: { persistSession: false } });
  const r = await sb.auth.signInWithPassword({ email: `p1test.${n}@picklepro.test`, password: 'Phase1Test!234' });
  if (r.error) throw r.error; return { sb, uid: r.data.user.id, token: r.data.session.access_token };
}
const fn = async (name, body, token) => {
  const res = await fetch(`${URL_}/functions/v1/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const [customer, mfg, admin] = await Promise.all([login('customer'), login('manufacturer'), login('admin')]);
const { data: addr } = await customer.sb.from('customer_addresses').select('id').limit(1);
let ok = true;
try {
  await fn('new-customer-orders', { action: 'upsert_product_mapping', productId: P, manufacturerId: MFG, notes: 'concurrency test' }, admin.token);
  const s = await fn('new-stock-availability', { action: 'manufacturer_set_stock', productId: P, sizeLabel: SIZE, availableJars: K }, mfg.token);
  if (s.status !== 200) throw new Error('set stock failed ' + JSON.stringify(s.data));
  const results = await Promise.all(Array.from({ length: N }, (_, i) => fn('new-customer-orders', {
    action: 'place', paymentMethod: 'Cash on Delivery', addressId: addr?.[0]?.id, deliverySlot: 'morning',
    idempotencyKey: `conc-${RUN}-${i}`, items: [{ productId: P, sizeLabel: SIZE, quantity: 1 }],
  }, customer.token)));
  const wins = results.filter((r) => r.status === 200);
  const losses = results.filter((r) => r.status !== 200);
  console.log(`${wins.length} succeeded, ${losses.length} refused:`, [...new Set(losses.map((l) => `${l.status} ${l.data?.error}`))].join(' | '));
  const pass1 = wins.length === K && losses.every((l) => l.status >= 400 && l.status < 500);
  console.log(`${pass1 ? 'PASS' : 'FAIL'}  exactly ${K} of ${N} parallel orders accepted (no oversell, losers get 4xx)`);
  const { data: inv } = await mfg.sb.from('new_product_inventory').select('available_jars,reserved_jars').eq('product_id', P).eq('size_label', SIZE).maybeSingle();
  // available_jars = sellable now (reservations already moved out of it); reserved_jars = held by placed orders.
  const pass2 = inv && Number(inv.available_jars) === 0 && Number(inv.reserved_jars) === K;
  console.log(`${pass2 ? 'PASS' : 'FAIL'}  inventory consistent: 0 sellable, ${K} reserved (${JSON.stringify(inv)})`);
  ok = pass1 && pass2;
  for (const w of wins) await fn('new-customer-orders', { action: 'cancel', orderId: w.data.order.id, reason: 'Concurrency test cleanup' }, customer.token);
} finally {
  await fn('new-stock-availability', { action: 'manufacturer_set_stock', productId: P, sizeLabel: SIZE, availableJars: 0 }, mfg.token);
  await fn('new-customer-orders', { action: 'upsert_product_mapping', productId: P, manufacturerId: null, notes: 'concurrency cleanup' }, admin.token);
}
process.exit(ok ? 0 : 1);
