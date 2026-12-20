// PicklePro · live Razorpay TEST MODE test for manufacturer -> supplier "Pay Now" (Business Chat).
// Creates labelled data only (chat request_id "E2E-PAY-<ts>"), pays with Razorpay's official test instrument
// (test-mode Netbanking demo bank page: "Success" / "Failure" buttons — no real money, no card data), and checks:
//   quotation -> accepted -> PO (AWAITING_PAYMENT) -> pay_now (exact amount) -> Checkout -> server verify -> PAID
//   plus security: unauthenticated, wrong role, wrong party, invalid signature, wrong order, wrong association,
//   duplicate verify, duplicate attempt, failed payment, already paid, direct client writes, supplier cannot pay.
// Remove the data afterwards with supabase/tests/new_razorpay_b2b_payment_cleanup.sql.
//
// Run: TEST_PASSWORD=... SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... node supabase/tests/new_razorpay_b2b_payment_test.cjs
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const { createClient } = require(path.join(__dirname, '..', '..', 'node_modules', '@supabase', 'supabase-js'));

const U = process.env.SUPABASE_URL, K = process.env.SUPABASE_PUBLISHABLE_KEY, P = process.env.TEST_PASSWORD;
if (!U || !K || !P) { console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or TEST_PASSWORD.'); process.exit(2); }
const ID = (n) => `11111111-0000-4000-8000-00000000000${n}`;
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(detail).slice(0, 400)}`); }
};

async function session(email) {
  const c = createClient(U, K, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: P });
  if (error) throw new Error(`${email}: ${error.message}`);
  return { client: c, token: data.session.access_token };
}
async function call(fn, tok, body) {
  const r = await fetch(`${U}/functions/v1/${fn}`, { method: 'POST', headers: { apikey: K, 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const pay = (tok, body) => call('new-b2b-payments', tok, body);

async function makePo(mfg, sup, label, qty, price) {
  let r = await call('new-business-chat', mfg, { action: 'open_conversation', supplierUserId: ID(3), requestId: label, ingredientName: 'E2E Pay Test Chilli', requiredQuantity: qty, unit: 'kg' });
  const conv = r.body.conversation;
  r = await call('new-business-chat', mfg, { action: 'create_quotation', conversationId: conv.id, materialName: 'E2E Pay Test Chilli', requiredQuantity: qty, unit: 'kg', requiredGrade: 'Test', expectedPrice: price });
  const q = r.body.quotation;
  await call('new-business-chat', sup, { action: 'respond_quotation', quotationId: q.id, quotedPricePerUnit: price, availableQuantity: qty, deliveryCommitment: 'E2E test' });
  r = await call('new-business-chat', mfg, { action: 'update_quotation_status', quotationId: q.id, status: 'Accepted' });
  return { conversationId: conv.id, quotationId: q.id, poId: r.body.createdPurchaseOrderId ?? r.body.quotation?.linkedPurchaseOrderId };
}

/** Opens official Razorpay Checkout (test key from the server) and completes the demo-bank page with `outcome`. */
async function checkout(browser, cfg, outcome) {
  const html = `<!doctype html><html><body><script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <script>window.__res=null;function go(){const r=new Razorpay({key:${JSON.stringify(cfg.keyId)},amount:${cfg.amountPaise},currency:'INR',order_id:${JSON.stringify(cfg.razorpayOrderId)},name:'PicklePro TEST',description:'E2E',prefill:{name:'E2E Test'},handler:function(x){window.__res={ok:true,...x}},modal:{ondismiss:function(){window.__res=window.__res||{dismissed:true}}}});r.on('payment.failed',function(e){window.__res={failed:true,code:e.error&&e.error.code}});r.open();}</script></body></html>`;
  const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end(html); });
  await new Promise((r) => srv.listen(0, r));
  const ctx = await browser.newContext({ viewport: { width: 420, height: 860 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`http://localhost:${srv.address().port}/`);
    await page.waitForFunction(() => typeof Razorpay !== 'undefined', null, { timeout: 30000 });
    await page.evaluate(() => go());
    const fr = await (async () => {
      for (let i = 0; i < 40; i++) {
        const f = page.frames().find((x) => x.url().startsWith('https://api.razorpay.com/v1/checkout'));
        if (f && (await f.locator('input[name=contact]').count().catch(() => 0))) return f;
        await page.waitForTimeout(500);
      }
      throw new Error('Checkout frame did not load');
    })();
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
  } finally {
    await ctx.close(); srv.close();
  }
}

(async () => {
  const [M, S, S2, C] = await Promise.all([
    session('p1test.manufacturer@picklepro.test'), session('p1test.supplier@picklepro.test'),
    session('p1test.supplier2@picklepro.test'), session('p1test.customer@picklepro.test'),
  ]);
  const ts = Date.now();
  const A = await makePo(M.token, S.token, `E2E-PAY-${ts}-A`, 5, 2.5); // Rs 12.50 -> 1250 paise
  const B = await makePo(M.token, S.token, `E2E-PAY-${ts}-B`, 3, 4);   // Rs 12.00 -> 1200 paise (failure path)
  check('quotation acceptance created two AWAITING_PAYMENT purchase orders', Boolean(A.poId && B.poId), { A, B });
  const poA = (await M.client.from('new_purchase_orders').select('*').eq('id', A.poId).single()).data;
  check('PO A is awaiting payment for the quoted total', poA?.status === 'AWAITING_PAYMENT' && poA?.payment_status === 'UNPAID' && Number(poA?.total_amount) === 12.5, poA);

  // --- authorization of pay_now
  let r = await pay(null, { action: 'pay_now', orderId: A.poId });
  check('unauthenticated pay_now is refused (401)', r.status === 401, r);
  r = await pay(S.token, { action: 'pay_now', orderId: A.poId });
  check('supplier cannot start a payment on its own order (403)', r.status === 403, r);
  r = await pay(S2.token, { action: 'pay_now', orderId: A.poId });
  check('another supplier cannot see the order (404)', r.status === 404, r);
  r = await pay(C.token, { action: 'pay_now', orderId: A.poId });
  check('customer cannot see the order (404)', r.status === 404, r);

  // --- pay_now creates the Razorpay order for the exact DB amount; a second tap reuses it
  r = await pay(M.token, { action: 'pay_now', quotationId: A.quotationId });
  const reqA = r.body.paymentRequest, cfgA = r.body.checkout;
  check('pay_now (by quotation id) creates a test-mode Razorpay order for exactly 1250 paise',
    r.status === 200 && cfgA?.amountPaise === 1250 && String(cfgA?.keyId).startsWith('rzp_test_') && /^order_/.test(cfgA?.razorpayOrderId) && reqA?.status === 'CREATED', r);
  check('the Razorpay key secret is never returned to the client', !JSON.stringify(r.body).match(/secret/i), Object.keys(r.body));
  r = await pay(M.token, { action: 'pay_now', orderId: A.poId });
  check('a second Pay Now tap reuses the same request and Razorpay order (no duplicate)', r.status === 200 && r.body.reused === true && r.body.paymentRequest?.id === reqA?.id && r.body.checkout?.razorpayOrderId === cfgA?.razorpayOrderId, r);
  const [x1, x2] = await Promise.all([pay(M.token, { action: 'pay_now', orderId: A.poId }), pay(M.token, { action: 'pay_now', orderId: A.poId })]);
  check('concurrent Pay Now taps return the same single request', x1.body.paymentRequest?.id === reqA?.id && x2.body.paymentRequest?.id === reqA?.id, [x1.body, x2.body]);
  const { data: active } = await M.client.from('new_supplier_payment_requests').select('id,status').eq('purchase_order_id', A.poId);
  check('exactly one payment request exists for PO A', (active ?? []).length === 1, active);
  const { data: msgs } = await M.client.from('new_business_messages').select('sender_role,message_type,metadata').eq('conversation_id', A.conversationId).eq('message_type', 'payment_request');
  check('the chat shows one payment card started by the manufacturer', (msgs ?? []).length === 1 && msgs[0].sender_role === 'manufacturer' && msgs[0].metadata?.initiatedBy === 'manufacturer', msgs);

  // --- direct client writes are denied (RLS / grants)
  const upd1 = await S.client.from('new_supplier_payment_requests').update({ status: 'PAID' }).eq('id', reqA.id).select();
  check('supplier cannot set its payment request PAID directly', Boolean(upd1.error) || (upd1.data ?? []).length === 0, upd1);
  const upd2 = await M.client.from('new_supplier_payment_requests').update({ status: 'PAID' }).eq('id', reqA.id).select();
  check('manufacturer cannot set the payment request PAID directly', Boolean(upd2.error) || (upd2.data ?? []).length === 0, upd2);
  const upd3 = await S.client.from('new_purchase_orders').update({ payment_status: 'PAID' }).eq('id', A.poId).select();
  check('supplier cannot set the purchase order PAID directly', Boolean(upd3.error) || (upd3.data ?? []).length === 0, upd3);
  const rpc1 = await S.client.rpc('new_b2b_payment_mark_paid', { p_payment_request_id: reqA.id, p_razorpay_order_id: cfgA.razorpayOrderId, p_razorpay_payment_id: 'pay_fake', p_amount_paise: 1250, p_method: 'x', p_source: 'system', p_webhook_event_id: null });
  check('clients cannot call the mark-paid RPC', Boolean(rpc1.error), rpc1);
  const rpc2 = await M.client.rpc('new_b2b_payment_open_by_manufacturer', { p_purchase_order_id: A.poId, p_manufacturer_user_id: ID(2), p_razorpay_order_id: 'order_fake', p_mode: 'test' });
  check('clients cannot call the open-payment RPC', Boolean(rpc2.error), rpc2);
  const ins = await M.client.from('new_supplier_payment_history').insert({ payment_request_id: reqA.id, purchase_order_id: A.poId, payment_status: 'PAID', event_source: 'system', amount_inr: 12.5, amount_paise: 1250 }).select();
  check('clients cannot insert payment history', Boolean(ins.error), ins);

  // --- verify before paying / forged values
  r = await pay(M.token, { action: 'verify', paymentRequestId: reqA.id, razorpay_order_id: cfgA.razorpayOrderId, razorpay_payment_id: 'pay_FAKE000000000', razorpay_signature: 'f'.repeat(64) });
  check('forged signature is rejected and nothing is marked paid (400)', r.status === 400, r);

  // --- real Test Mode payment through official Checkout (demo bank "Success")
  const browser = await chromium.launch();
  let resA;
  try { resA = await checkout(browser, cfgA, 'success'); } catch (e) { resA = { error: String(e) }; }
  check('Razorpay test Checkout completed with a payment id and signature', Boolean(resA?.ok && resA.razorpay_payment_id && resA.razorpay_signature && resA.razorpay_order_id === cfgA.razorpayOrderId), resA);
  let row = (await M.client.from('new_supplier_payment_requests').select('status').eq('id', reqA.id).single()).data;
  check('Checkout success alone does not mark anything paid (server verification required)', row?.status !== 'PAID', row);

  r = await pay(S.token, { action: 'verify', paymentRequestId: reqA.id, ...pick(resA) });
  check('supplier cannot verify (mark paid) its own payment request (403)', r.status === 403, r);
  r = await pay(M.token, { action: 'verify', paymentRequestId: reqA.id, ...pick(resA), razorpay_signature: flip(resA?.razorpay_signature) });
  check('real payment with a tampered signature is rejected (400)', r.status === 400, r);
  r = await pay(M.token, { action: 'verify', paymentRequestId: reqA.id, ...pick(resA), razorpay_order_id: 'order_SOMEOTHER0000' });
  check('real payment presented with a different order id is rejected (400)', r.status === 400, r);

  // B: payment request for PO B, then present A's genuine payment against B (wrong association)
  r = await pay(M.token, { action: 'pay_now', orderId: B.poId });
  const reqB = r.body.paymentRequest, cfgB = r.body.checkout;
  check('pay_now for PO B creates its own order for exactly 1200 paise', r.status === 200 && cfgB?.amountPaise === 1200 && cfgB.razorpayOrderId !== cfgA.razorpayOrderId, r);
  r = await pay(M.token, { action: 'verify', paymentRequestId: reqB.id, ...pick(resA) });
  check("PO A's genuine payment cannot be used to pay PO B (400)", r.status === 400, r);
  r = await pay(M.token, { action: 'verify', paymentRequestId: reqB.id, razorpay_order_id: cfgB.razorpayOrderId, razorpay_payment_id: resA?.razorpay_payment_id, razorpay_signature: resA?.razorpay_signature });
  check("PO A's payment id with B's order id fails signature verification (400)", r.status === 400, r);

  r = await pay(M.token, { action: 'verify', paymentRequestId: reqA.id, ...pick(resA) });
  check('genuine payment verifies: signature + captured amount + order match -> PAID', r.status === 200 && r.body.ok === true && r.body.paymentRequest?.status === 'PAID' && r.body.orderPaymentStatus === 'PAID', r);
  const poA2 = (await S.client.from('new_purchase_orders').select('status,payment_status,payment_terms,paid_at').eq('id', A.poId).single()).data;
  check('supplier sees PO A as PAID and CONFIRMED', poA2?.payment_status === 'PAID' && poA2?.status === 'CONFIRMED' && poA2?.paid_at, poA2);
  r = await pay(M.token, { action: 'verify', paymentRequestId: reqA.id, ...pick(resA) });
  check('duplicate verification is idempotent (still PAID, no error)', r.status === 200 && r.body.paymentRequest?.status === 'PAID', r);
  const { data: hist } = await S.client.from('new_supplier_payment_history').select('payment_status,razorpay_payment_id,amount_inr,event_source').eq('purchase_order_id', A.poId).eq('payment_status', 'PAID');
  check('exactly one PAID history row, with the Razorpay payment id and amount (no double count)', (hist ?? []).length === 1 && hist[0].razorpay_payment_id === resA.razorpay_payment_id && Number(hist[0].amount_inr) === 12.5, hist);
  r = await pay(M.token, { action: 'pay_now', orderId: A.poId });
  check('Pay Now on an already-paid order is refused (409 ALREADY_PAID)', r.status === 409 && r.body.code === 'ALREADY_PAID', r);
  const sData = await pay(S.token, { action: 'data', conversationId: A.conversationId });
  const sReq = (sData.body.paymentRequests ?? []).find((x) => x.id === reqA.id);
  check('supplier payment view: amount, PO, manufacturer, Razorpay reference, paid date', sReq?.status === 'PAID' && sReq.agreedAmountInr === 12.5 && sReq.purchaseOrderId === A.poId && sReq.manufacturerUserId === ID(2) && sReq.razorpayPaymentId === resA.razorpay_payment_id && Boolean(sReq.paidAt), sReq);
  const otherSup = await S2.client.from('new_supplier_payment_requests').select('id').eq('id', reqA.id);
  check('another supplier cannot read this payment (RLS)', (otherSup.data ?? []).length === 0, otherSup);
  const cust = await C.client.from('new_supplier_payment_history').select('id').eq('purchase_order_id', A.poId);
  check('customer cannot read B2B payment history (RLS)', (cust.data ?? []).length === 0, cust);

  // --- failed payment on PO B (demo bank "Failure")
  let resB;
  try { resB = await checkout(browser, cfgB, 'failure'); } catch (e) { resB = { error: String(e) }; }
  check('Razorpay test Checkout reports the failed payment', Boolean(resB?.failed), resB);
  r = await pay(M.token, { action: 'mark_failed', paymentRequestId: reqB.id, cancelledOnly: false, reason: 'E2E test failure' });
  check('failed payment is recorded as FAILED (no captured payment found at Razorpay)', r.status === 200 && r.body.reconciledToPaid === false && r.body.paymentRequest?.status === 'FAILED', r);
  const poB = (await M.client.from('new_purchase_orders').select('status,payment_status').eq('id', B.poId).single()).data;
  check('PO B stays AWAITING_PAYMENT / UNPAID after the failure', poB?.status === 'AWAITING_PAYMENT' && poB?.payment_status === 'UNPAID', poB);
  r = await pay(M.token, { action: 'pay_now', orderId: B.poId });
  check('retry after failure opens a fresh Razorpay order (old one is not reused)', r.status === 200 && r.body.reused === false && r.body.checkout?.razorpayOrderId !== cfgB.razorpayOrderId, r);
  const reqB2 = r.body.paymentRequest;
  r = await pay(M.token, { action: 'mark_failed', paymentRequestId: reqB2.id, cancelledOnly: true, reason: 'Checkout closed' });
  check('closing Checkout (cancel) keeps the request open as PENDING, not paid', r.status === 200 && r.body.paymentRequest?.status === 'PENDING', r);
  r = await pay(M.token, { action: 'status', paymentRequestId: reqB2.id });
  check('status reconcile finds no captured payment and does not mark paid', r.status === 200 && r.body.paymentStatus !== 'PAID', r);

  // --- declined / cancelled orders cannot be paid
  let cancel = await S.client.rpc('new_po_update_status', { p_purchase_order_id: B.poId, p_status: 'CANCELLED', p_note: 'E2E decline', p_dispatch_reference: null });
  check('supplier cannot decline while the manufacturer has a payment open (guard)', Boolean(cancel.error) && /open payment request/i.test(cancel.error.message), cancel);
  r = await pay(S.token, { action: 'cancel', paymentRequestId: reqB2.id, reason: 'E2E: supplier declines order' });
  check('supplier can cancel the open (unpaid) payment request', r.status === 200 && r.body.paymentRequest?.status === 'CANCELLED', r);
  cancel = await S.client.rpc('new_po_update_status', { p_purchase_order_id: B.poId, p_status: 'CANCELLED', p_note: 'E2E decline', p_dispatch_reference: null });
  r = await pay(M.token, { action: 'pay_now', orderId: B.poId });
  check('a declined (cancelled) purchase order cannot be paid (409 NOT_PAYABLE)', !cancel.error && r.status === 409 && r.body.code === 'NOT_PAYABLE', { cancel: cancel.error, r });
  r = await pay(M.token, { action: 'checkout_config', paymentRequestId: reqB2.id });
  check('a cancelled payment request cannot be opened in Checkout (409)', r.status === 409, r);

  await browser.close();
  console.log(JSON.stringify({ labels: [`E2E-PAY-${ts}-A`, `E2E-PAY-${ts}-B`], poA: A.poId, poB: B.poId, paymentId: resA?.razorpay_payment_id }));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

function pick(res) {
  return { razorpay_order_id: res?.razorpay_order_id, razorpay_payment_id: res?.razorpay_payment_id, razorpay_signature: res?.razorpay_signature };
}
function flip(sig) {
  const s = String(sig || '0');
  return (s[0] === 'a' ? 'b' : 'a') + s.slice(1);
}
