// PicklePro · live Razorpay TEST MODE test for the customer checkout (create-payment-order -> Checkout -> verify-payment).
// Uses the fixture customer/manufacturer accounts and maps ONE catalog product (prod-avakaya) to the test manufacturer.
// PRECONDITION: customer orders allocate from QC-approved, unexpired finished batch stock (FIFO). If the test
// manufacturer has none for prod-avakaya / 500 g, the payment part is reported as BLOCKED (not failed, not faked) and
// only the checks that need no stock run. Afterwards remove the mapping (admin) — the script does this itself. Pays with Razorpay's official
// test instrument (test-mode Netbanking demo bank "Success"/"Failure" page): no real money, no card data.
// Test orders are then cancelled/rejected (paid one is refunded in TEST mode) and stay as records of the fixture customer.
//
// Run: TEST_PASSWORD=... SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... node supabase/tests/new_razorpay_customer_payment_test.cjs
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const { createClient } = require(path.join(__dirname, '..', '..', 'node_modules', '@supabase', 'supabase-js'));

const U = process.env.SUPABASE_URL, K = process.env.SUPABASE_PUBLISHABLE_KEY, P = process.env.TEST_PASSWORD;
if (!U || !K || !P) { console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or TEST_PASSWORD.'); process.exit(2); }
const MFG = '11111111-0000-4000-8000-000000000002';
const P1 = 'prod-avakaya', SIZE = '500 g';
const RUN = Date.now().toString(36);
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(detail).slice(0, 400)}`); }
};
async function session(name) {
  const c = createClient(U, K, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email: `p1test.${name}@picklepro.test`, password: P });
  if (error) throw new Error(`${name}: ${error.message}`);
  return { sb: c, token: data.session.access_token, uid: data.user.id };
}
async function fn(name, body, tok) {
  const r = await fetch(`${U}/functions/v1/${name}`, { method: 'POST', headers: { apikey: K, 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}

async function checkout(browser, cfg, outcome) {
  const html = `<!doctype html><html><body><script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <script>window.__res=null;function go(){const r=new Razorpay({key:${JSON.stringify(cfg.keyId)},amount:${cfg.amount},currency:'INR',order_id:${JSON.stringify(cfg.razorpayOrderId)},name:'PicklePro TEST',description:'E2E customer',prefill:{name:'E2E Customer'},handler:function(x){window.__res={ok:true,...x}},modal:{ondismiss:function(){window.__res=window.__res||{dismissed:true}}}});r.on('payment.failed',function(e){window.__res={failed:true,code:e.error&&e.error.code}});r.open();}</script></body></html>`;
  const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end(html); });
  await new Promise((r) => srv.listen(0, r));
  const ctx = await browser.newContext({ viewport: { width: 420, height: 860 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`http://localhost:${srv.address().port}/`);
    await page.waitForFunction(() => typeof Razorpay !== 'undefined', null, { timeout: 30000 });
    await page.evaluate(() => go());
    let fr = null;
    for (let i = 0; i < 40 && !fr; i++) {
      const f = page.frames().find((x) => x.url().startsWith('https://api.razorpay.com/v1/checkout'));
      if (f && (await f.locator('input[name=contact]').count().catch(() => 0))) fr = f; else await page.waitForTimeout(500);
    }
    if (!fr) throw new Error('Checkout frame did not load');
    await fr.locator('input[name=contact]').first().click();
    await fr.locator('input[name=contact]').first().pressSequentially('7012345678', { delay: 30 });
    await page.waitForTimeout(1500);
    const cont = fr.getByRole('button', { name: /^continue$/i });
    if ((await cont.count()) && (await cont.isVisible())) await cont.click();
    await fr.locator('[data-testid=netbanking]').first().waitFor({ timeout: 20000 });
    const popP = ctx.waitForEvent('page', { timeout: 30000 });
    await fr.locator('[data-testid=netbanking]').first().click();
    const pop = await popP;
    await pop.waitForLoadState('domcontentloaded');
    await pop.getByRole('button', { name: new RegExp(`^${outcome}$`, 'i') }).click({ timeout: 30000 });
    await page.waitForFunction(() => window.__res && (window.__res.ok || window.__res.failed), null, { timeout: 60000 }).catch(() => {});
    return await page.evaluate(() => window.__res);
  } finally { await ctx.close(); srv.close(); }
}

(async () => {
  const [customer, mfg, admin, attacker] = await Promise.all([session('customer'), session('manufacturer'), session('admin'), session('attacker')]);
  const browser = await chromium.launch();
  const addrId = `e2e-rzp-${RUN}`;
  let blocked = false;
  try {
    // --- fixture: product mapped to the test manufacturer with 20 test jars; customer address
    let r = await fn('new-customer-orders', { action: 'upsert_product_mapping', productId: P1, manufacturerId: MFG, notes: 'e2e razorpay' }, admin.token);
    check('setup: product mapped to the test manufacturer', r.status === 200, r);
    r = await fn('new-stock-availability', { action: 'manufacturer_set_stock', productId: P1, sizeLabel: SIZE, availableJars: 20 }, mfg.token);
    check('manual restock is refused (stock only from QC-approved batches)', r.status === 409, r);
    const ad = await customer.sb.from('customer_addresses').insert({ user_id: customer.uid, id: addrId, label: 'Home', line1: '12 Test Street, Hyderabad', line2: 'Telangana 500001' }).select();
    check('setup: delivery address saved', !ad.error, ad.error);
    const { data: prod } = await customer.sb.from('customer_products').select('price').eq('id', P1).single();

    // --- create-payment-order: server prices, idempotent
    const body = { items: [{ productId: P1, sizeLabel: SIZE, quantity: 2, price: 1, unitPrice: 1 }], addressId: addrId, deliverySlot: 'morning', idempotencyKey: `e2e-rzp-${RUN}-1` };
    r = await fn('create-payment-order', body, null);
    check('create-payment-order requires login (401)', r.status === 401, r);
    r = await fn('create-payment-order', body, customer.token);
    const o1 = r.body;
    if (r.status === 409 && /QC-approved|stock/i.test(String(r.body.error))) {
      console.log(`BLOCKED customer payment: ${r.body.error} (no QC-released finished stock for the test manufacturer)`);
      r = await fn('verify-payment', { razorpay_order_id: 'order_NOTMINE000000', razorpay_payment_id: 'pay_FAKE0000000', razorpay_signature: 'f'.repeat(64) }, customer.token);
      check('verify-payment refuses an order that is not the caller\'s (404)', r.status === 404, r);
      r = await fn('verify-payment', {}, null);
      check('verify-payment requires login (401)', r.status === 401, r);
      r = await fn('check-payment-status', { orderId: '00000000-0000-4000-8000-000000000000' }, attacker.token);
      check('check-payment-status refuses unknown/foreign orders (403/404)', r.status === 403 || r.status === 404, r);
      r = await fn('new-razorpay-webhook', { event: 'payment.captured' }, null);
      check('unsigned webhook call is rejected (401/503)', r.status === 401 || r.status === 503 || r.status === 400, r);
      const upd = await customer.sb.from('customer_orders').update({ payment_status: 'PAID' }).eq('user_id', customer.uid).select('id');
      check('customer cannot set any order PAID directly', Boolean(upd.error) || (upd.data ?? []).length === 0, upd);
      r = await fn('new-customer-orders', { action: 'place', paymentMethod: 'Razorpay', addressId: addrId, deliverySlot: 'morning', idempotencyKey: `e2e-rzp-${RUN}-x`, items: [{ productId: P1, sizeLabel: SIZE, quantity: 1 }] }, customer.token);
      check('online payment cannot bypass create-payment-order (400)', r.status === 400, r);
      blocked = true;
      throw new Error('__BLOCKED__');
    }
    check('Razorpay test order created for the server-computed total (client prices ignored)',
      r.status === 200 && /^order_/.test(o1.razorpayOrderId) && String(o1.keyId).startsWith('rzp_test_') && o1.amount >= Number(prod.price) * 2 * 100 && Number.isInteger(o1.amount), r);
    check('the key secret is never returned', !JSON.stringify(o1).match(/secret/i), Object.keys(o1));
    r = await fn('create-payment-order', body, customer.token);
    check('retry with the same idempotency key returns the same order + Razorpay order (no duplicate order)', r.status === 200 && r.body.orderId === o1.orderId && r.body.razorpayOrderId === o1.razorpayOrderId && r.body.duplicate === true, r);
    const { data: dbo } = await customer.sb.from('customer_orders').select('total,payment_status,awaiting_payment,razorpay_order_id').eq('id', o1.orderId).single();
    check('DB order total matches the Razorpay amount; order awaits payment', Number(dbo.total) * 100 === o1.amount && dbo.awaiting_payment === true && dbo.payment_status !== 'PAID', dbo);
    r = await fn('new-customer-orders', { action: 'manufacturer_orders' }, mfg.token);
    check('unpaid online order is NOT shown to the manufacturer yet', r.status === 200 && !(r.body.orders ?? []).some((o) => (o.id ?? o.orderId) === o1.orderId), r.status);
    const upd = await customer.sb.from('customer_orders').update({ payment_status: 'PAID' }).eq('id', o1.orderId).select();
    check('customer cannot set the order PAID directly', Boolean(upd.error) || (upd.data ?? []).length === 0 || upd.data[0].payment_status !== 'PAID', upd);
    r = await fn('verify-payment', { razorpay_order_id: o1.razorpayOrderId, razorpay_payment_id: 'pay_FAKE0000000', razorpay_signature: 'f'.repeat(64) }, customer.token);
    check('forged signature rejected (400) — order not paid', r.status === 400, r);

    // --- real test payment
    const res = await checkout(browser, o1, 'success');
    check('Razorpay test Checkout returned payment id + signature', Boolean(res?.ok && res.razorpay_payment_id && res.razorpay_signature), res);
    const { data: before } = await customer.sb.from('customer_orders').select('payment_status').eq('id', o1.orderId).single();
    check('Checkout success alone does not mark the order paid', before.payment_status !== 'PAID', before);
    const v = { razorpay_order_id: res.razorpay_order_id, razorpay_payment_id: res.razorpay_payment_id, razorpay_signature: res.razorpay_signature };
    r = await fn('verify-payment', v, attacker.token);
    check("another customer cannot verify this customer's payment (404)", r.status === 404, r);
    r = await fn('verify-payment', { ...v, razorpay_signature: (v.razorpay_signature[0] === 'a' ? 'b' : 'a') + v.razorpay_signature.slice(1) }, customer.token);
    check('tampered signature on a real payment rejected (400)', r.status === 400, r);
    r = await fn('verify-payment', v, customer.token);
    check('verify-payment: signature + captured + amount -> PAID', r.status === 200 && r.body.paymentStatus === 'PAID', r);
    r = await fn('verify-payment', v, customer.token);
    check('duplicate verification is idempotent (PAID, no second payment)', r.status === 200 && r.body.paymentStatus === 'PAID', r);
    const { data: after } = await customer.sb.from('customer_orders').select('payment_status,awaiting_payment,razorpay_payment_id,status').eq('id', o1.orderId).single();
    check('order is PAID with the Razorpay payment id', after.payment_status === 'PAID' && after.razorpay_payment_id === res.razorpay_payment_id && after.awaiting_payment === false, after);
    r = await fn('create-payment-order', body, customer.token);
    check('re-submitting the paid checkout is refused (409 ALREADY_PAID, no new charge)', r.status === 409 && r.body.code === 'ALREADY_PAID', r);
    r = await fn('new-customer-orders', { action: 'my_orders' }, customer.token);
    check('customer sees the paid order in My Orders (confirmation)', (r.body.orders ?? []).some((o) => o.id === o1.orderId), r.status);
    r = await fn('new-customer-orders', { action: 'manufacturer_orders' }, mfg.token);
    check('paid order now appears for the manufacturer', (r.body.orders ?? []).some((o) => (o.id ?? o.orderId) === o1.orderId), r.status);
    r = await fn('check-payment-status', { orderId: o1.orderId }, attacker.token);
    check('check-payment-status refuses another customer (403/404)', r.status === 403 || r.status === 404, r);

    // --- failed payment
    const body2 = { ...body, items: [{ productId: P1, sizeLabel: SIZE, quantity: 1 }], idempotencyKey: `e2e-rzp-${RUN}-2` };
    r = await fn('create-payment-order', body2, customer.token);
    const o2 = r.body;
    check('second checkout gets its own order', r.status === 200 && o2.orderId !== o1.orderId, r);
    const res2 = await checkout(browser, o2, 'failure');
    check('Razorpay test Checkout reports the failed payment', Boolean(res2?.failed), res2);
    r = await fn('check-payment-status', { orderId: o2.orderId }, customer.token);
    const { data: o2db } = await customer.sb.from('customer_orders').select('payment_status').eq('id', o2.orderId).single();
    check('failed payment never becomes PAID', o2db.payment_status !== 'PAID' && r.body?.paymentStatus !== 'PAID', { r: r.body, o2db });
    r = await fn('new-customer-orders', { action: 'manufacturer_orders' }, mfg.token);
    check('failed/unpaid order is not sent to the manufacturer', !(r.body.orders ?? []).some((o) => (o.id ?? o.orderId) === o2.orderId), r.status);

    // --- COD unchanged
    r = await fn('new-customer-orders', { action: 'place', paymentMethod: 'Cash on Delivery', addressId: addrId, deliverySlot: 'morning', idempotencyKey: `e2e-rzp-${RUN}-cod`, items: [{ productId: P1, sizeLabel: SIZE, quantity: 1 }] }, customer.token);
    const cod = r.body.order;
    check('Cash on Delivery still places an order without Razorpay', r.status === 200 && cod?.id && !/^PAID$/i.test(String(cod.paymentStatus)), r);

    // --- tidy test orders (stock released; paid one refunded in TEST mode)
    if (cod?.id) await fn('new-customer-orders', { action: 'cancel', orderId: cod.id, reason: 'E2E test cleanup' }, customer.token);
    r = await fn('new-customer-orders', { action: 'update_status', orderId: o1.orderId, status: 'REJECTED', rejectionReason: 'E2E Razorpay test cleanup' }, mfg.token);
    check('cleanup: paid test order rejected by manufacturer (test-mode refund started)', r.status === 200, r);
  } catch (e) {
    if (String(e?.message) !== '__BLOCKED__') check('runner', false, String(e?.stack ?? e));
  } finally {
    await browser.close();
    await fn('new-customer-orders', { action: 'upsert_product_mapping', productId: P1, manufacturerId: null, notes: 'e2e cleanup' }, admin.token);
    await customer.sb.from('customer_addresses').delete().eq('id', addrId);
  }
  console.log(`\n${pass} passed, ${fail} failed${blocked ? ' (customer payment BLOCKED: no QC-released stock)' : ''}`);
  process.exit(fail ? 1 : 0);
})();
