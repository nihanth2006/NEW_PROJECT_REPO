// PicklePro · live browser check of the Purchase Order detail screens (manufacturer + supplier) on the web build.
// Creates labelled data only (chat request_id "E2E-PAY-UI-<ts>"), pays with Razorpay TEST MODE through the app's own
// Pay Now button (official Checkout, test-mode Netbanking demo bank "Success" — no real money, no card data), and checks:
//   - manufacturer PO detail: Awaiting payment + Pay Now for the exact amount -> in-app Checkout -> server verify -> Paid
//   - supplier order detail open at the same time updates to Paid by Realtime (no reload)
//   - supplier decline needs a reason; manufacturer screen shows the cancellation by Realtime, no Pay Now
//   - partial receipt -> supplier invoice preview equals the server bill (ORIGINAL); later accepted quantity ->
//     SUPPLEMENTARY invoice for only that quantity; rejected quantity never billed; no third invoice possible
//   - manufacturer PO detail lists Original + Supplementary invoices (Realtime) and the Razorpay reference
//   - no page errors / 4xx-5xx from Supabase on these screens
// Remove the data afterwards with supabase/tests/new_razorpay_b2b_payment_cleanup.sql.
//
// Run: TEST_PASSWORD=... SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... APP_URL=http://localhost:8790 \
//      node supabase/tests/new_po_detail_browser_test.cjs   (APP_URL serves `npx expo export --platform web`)
const path = require('node:path');
const { chromium } = require('playwright');
const { createClient } = require(path.join(__dirname, '..', '..', 'node_modules', '@supabase', 'supabase-js'));

const U = process.env.SUPABASE_URL, K = process.env.SUPABASE_PUBLISHABLE_KEY, P = process.env.TEST_PASSWORD;
const APP = process.env.APP_URL || 'http://localhost:8790';
if (!U || !K || !P) { console.error('Missing SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or TEST_PASSWORD.'); process.exit(2); }
const ID = (n) => `11111111-0000-4000-8000-00000000000${n}`;
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} — ${JSON.stringify(detail ?? '').slice(0, 400)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function session(email) {
  const c = createClient(U, K, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: P });
  if (error) throw new Error(`${email}: ${error.message}`);
  return { client: c, token: data.session.access_token };
}
async function call(fn, tok, body) {
  const r = await fetch(`${U}/functions/v1/${fn}`, { method: 'POST', headers: { apikey: K, 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
async function makePo(mfg, sup, label, qty, price) {
  let r = await call('new-business-chat', mfg, { action: 'open_conversation', supplierUserId: ID(3), requestId: label, ingredientName: 'E2E Pay UI Chilli', requiredQuantity: qty, unit: 'kg' });
  const conv = r.body.conversation;
  r = await call('new-business-chat', mfg, { action: 'create_quotation', conversationId: conv.id, materialName: 'E2E Pay UI Chilli', requiredQuantity: qty, unit: 'kg', requiredGrade: 'Test', expectedPrice: price });
  const q = r.body.quotation;
  await call('new-business-chat', sup, { action: 'respond_quotation', quotationId: q.id, quotedPricePerUnit: price, availableQuantity: qty, deliveryCommitment: 'E2E UI test' });
  r = await call('new-business-chat', mfg, { action: 'update_quotation_status', quotationId: q.id, status: 'Accepted' });
  return { conversationId: conv.id, quotationId: q.id, poId: r.body.createdPurchaseOrderId ?? r.body.quotation?.linkedPurchaseOrderId };
}

async function appPage(browser, email, errors, tag) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 1100 } });
  const page = await ctx.newPage();
  const rt = [];
  page.on('websocket', (ws) => ws.on('framereceived', (f) => { const x = String(f.payload); try { const [, , topic, ev, pl] = JSON.parse(x); if (topic === 'phoenix') return; rt.push(`${topic} ${ev} ${pl?.status ?? ''} ${pl?.data?.table ?? ''} ${pl?.data?.type ?? ''} ${pl?.data?.record?.status ?? ''} ${pl?.message ?? ''}`); } catch {} }));
  page.on('pageerror', (e) => errors.push(`${tag} PAGEERROR ${e.message.slice(0, 160)}`));
  page.on('response', (r) => { if (r.url().startsWith(U) && r.status() >= 400 && !r.url().includes('/auth/v1/token')) errors.push(`${tag} HTTP ${r.status()} ${r.url().replace(U, '').slice(0, 120)}`); });
  await page.goto(`${APP}/auth/login`, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForTimeout(1500);
  await page.locator('input').nth(0).fill(email);
  await page.locator('input').nth(1).fill(P);
  await page.getByText('Sign in securely').click();
  await page.waitForTimeout(8000);
  return { ctx, page, rt };
}
const bodyText = async (page) => (await page.innerText('body')).replace(/\s+/g, ' ');
async function waitText(page, re, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (re.test(await bodyText(page))) return true; await page.waitForTimeout(700); }
  return false;
}
/** Completes official Razorpay test Checkout opened by the app (Netbanking demo bank, outcome Success/Failure). */
async function completeCheckout(page, outcome) {
  const fr = await (async () => {
    for (let i = 0; i < 60; i++) {
      const f = page.frames().find((x) => x.url().startsWith('https://api.razorpay.com/v1/checkout'));
      if (f && ((await f.locator('input[name=contact]').count().catch(() => 0)) || (await f.locator('[data-testid=netbanking]').count().catch(() => 0)))) return f;
      await page.waitForTimeout(500);
    }
    throw new Error('Checkout frame did not load');
  })();
  // The app pre-fills the signed-in account's phone; Checkout then skips its contact step.
  if (await fr.locator('input[name=contact]').count()) {
    await fr.locator('input[name=contact]').first().click();
    await fr.locator('input[name=contact]').first().pressSequentially('7012345678', { delay: 30 });
    await page.waitForTimeout(1500);
    const cont = fr.getByRole('button', { name: /^continue$/i });
    if ((await cont.count()) && (await cont.isVisible())) await cont.click();
  }
  await fr.locator('[data-testid=netbanking]').first().waitFor({ timeout: 20000 });
  const popP = page.context().waitForEvent('page', { timeout: 45000 });
  await fr.locator('[data-testid=netbanking]').first().click();
  // With a pre-filled contact the Netbanking option expands into a bank list: pick a test bank, then Continue.
  await page.waitForTimeout(3000);
  if (page.context().pages().length < 2) {
    await fr.getByText('BOB', { exact: true }).first().click().catch(() => {});
    await page.waitForTimeout(1500);
    if (page.context().pages().length < 2) {
      const cont = fr.getByRole('button', { name: /continue|pay/i }).last();
      if (await cont.count()) await cont.click().catch(() => {});
    }
  }
  const pop = await popP;
  await pop.waitForLoadState('domcontentloaded');
  await pop.getByRole('button', { name: new RegExp(`^${outcome}$`, 'i') }).click({ timeout: 30000 });
}

(async () => {
  const M = await session('p1test.manufacturer@picklepro.test');
  const S = await session('p1test.supplier@picklepro.test');
  const ts = Date.now();
  const A = await makePo(M.token, S.token, `E2E-PAY-UI-${ts}-A`, 2, 5.5); // Rs 11.00
  const B = await makePo(M.token, S.token, `E2E-PAY-UI-${ts}-B`, 1, 7); // Rs 7.00
  check('labelled test POs created (A Rs 11.00, B Rs 7.00)', Boolean(A.poId && B.poId), { A, B });
  const poNum = async (id) => (await M.client.from('new_purchase_orders').select('po_number').eq('id', id).single()).data?.po_number;
  const numA = await poNum(A.poId), numB = await poNum(B.poId);

  const browser = await chromium.launch();
  const errors = [];
  const mfg = await appPage(browser, 'p1test.manufacturer@picklepro.test', errors, 'mfg');
  const sup = await appPage(browser, 'p1test.supplier@picklepro.test', errors, 'sup');
  try {
    // --- A: manufacturer pays from the PO detail screen; supplier screen updates by Realtime
    await mfg.page.goto(`${APP}/manufacturer/newPurchaseOrderDetails?poId=${A.poId}`, { waitUntil: 'networkidle' });
    await sup.page.goto(`${APP}/supplier/order/${A.poId}`, { waitUntil: 'networkidle' });
    check('manufacturer PO detail shows the PO number and Pay Now for exactly Rs 11', await waitText(mfg.page, new RegExp(`${numA}.*Pay Now · ₹\\s?11(\\.00)?\\b`)), (await bodyText(mfg.page)).slice(0, 600));
    check('supplier order detail shows AWAITING PAYMENT with the agreed total', await waitText(sup.page, /Payment UNPAID/) && /Awaiting payment/.test(await bodyText(sup.page)), (await bodyText(sup.page)).slice(0, 600));
    check('supplier screen offers no way to mark its own order paid (no Pay Now / Mark paid button)', !/Pay Now · |Mark (as )?paid/i.test(await bodyText(sup.page)));
    await mfg.page.getByText(/^Pay Now · /).click();
    let paidOk = false;
    try { await completeCheckout(mfg.page, 'success'); paidOk = true; } catch (e) { check('in-app Razorpay Checkout completed', false, String(e)); }
    if (paidOk) check('in-app Razorpay Checkout (test mode) completed', true);
    check('manufacturer PO detail shows Paid with a Razorpay test payment reference after server verification', await waitText(mfg.page, /Amount paid.*Razorpay reference pay_[A-Za-z0-9]+/, 60000), (await bodyText(mfg.page)).slice(0, 800));
    check('supplier order detail switched to PAID by Realtime (no reload)', await waitText(sup.page, /Payment PAID/, 30000) && /Paid by manufacturer|pay_[A-Za-z0-9]+/.test(await bodyText(sup.page)), (await bodyText(sup.page)).slice(0, 800));
    const poA = (await S.client.from('new_purchase_orders').select('status,payment_status').eq('id', A.poId).single()).data;
    check('server state: PO A CONFIRMED / PAID', poA?.status === 'CONFIRMED' && poA?.payment_status === 'PAID', poA);
    check('manufacturer Pay Now button is gone once paid', !/Pay Now · /.test(await bodyText(mfg.page)));

    // --- B: supplier declines (reason required); manufacturer screen updates by Realtime
    await mfg.page.goto(`${APP}/manufacturer/newPurchaseOrderDetails?poId=${B.poId}`, { waitUntil: 'networkidle' });
    await sup.page.goto(`${APP}/supplier/order/${B.poId}`, { waitUntil: 'networkidle' });
    await waitText(mfg.page, /Pay Now · /);
    // Pay Now on the screen opens an open payment request only when pressed; none exists yet, so decline is allowed.
    await waitText(sup.page, /Decline this order/);
    await sup.page.getByText('Decline order', { exact: true }).click();
    check('decline without a reason is refused in the UI', await waitText(sup.page, /Enter a reason for declining/, 8000));
    let poB = (await S.client.from('new_purchase_orders').select('status').eq('id', B.poId).single()).data;
    check('server state unchanged after reasonless decline', poB?.status === 'AWAITING_PAYMENT', poB);
    await sup.page.getByLabel('Reason for declining').fill('E2E UI test: material unavailable').catch(async () => {
      const inputs = sup.page.locator('input'); await inputs.nth((await inputs.count()) - 1).fill('E2E UI test: material unavailable');
    });
    await sup.page.getByText('Decline order', { exact: true }).click();
    check('supplier decline with a reason succeeds', await waitText(sup.page, /Order declined|CANCELLED/, 15000), (await bodyText(sup.page)).slice(0, 500));
    poB = (await S.client.from('new_purchase_orders').select('status').eq('id', B.poId).single()).data;
    check('server state: PO B CANCELLED', poB?.status === 'CANCELLED', poB);
    const cancelSeen = await waitText(mfg.page, /cancel/i, 30000);
    if (!cancelSeen) console.log('  realtime trace (mfg):\n   ' + mfg.rt.filter((x) => x.includes(B.poId) || /postgres_changes/.test(x)).join('\n   '));
    check('manufacturer PO detail shows the cancellation by Realtime and no Pay Now', await waitText(mfg.page, /cancel/i, 30000) && !/Pay Now · /.test(await bodyText(mfg.page)), { body: (await bodyText(mfg.page)).slice(0, 300), ws: mfg.rt.filter((x) => x.includes(B.poId)) });
    const { data: hist } = await M.client.from('new_purchase_order_history').select('to_status,note').eq('purchase_order_id', B.poId).eq('to_status', 'CANCELLED');
    check('manufacturer can read the decline reason in the order history', (hist ?? []).some((h) => /material unavailable/.test(h.note || '')), hist);

    // --- A: supplier accepts the paid order for fulfilment from its order screen
    await sup.page.goto(`${APP}/supplier/order/${A.poId}`, { waitUntil: 'networkidle' });
    await waitText(sup.page, /Accept order for fulfilment/);
    await sup.page.getByText('Accept order for fulfilment', { exact: true }).click();
    check('supplier accepts the paid order for fulfilment (UI)', await waitText(sup.page, /Order accepted/, 15000), (await bodyText(sup.page)).slice(0, 400));

    // --- A: ship 2 kg, manufacturer accepts 1 (partial) -> original invoice from the supplier UI
    let r = await S.client.rpc('new_ship_create', { p_purchase_order_id: A.poId, p_quantity: 2, p_godown_id: null, p_ingredient_id: null });
    const shipId = r.data?.id ?? (Array.isArray(r.data) ? r.data[0]?.id : null);
    check('supplier creates a shipment for PO A', Boolean(shipId) && !r.error, r.error);
    for (const [stage, d] of [['ORDER_PREPARED', {}], ['PACKAGING_COMPLETED', {}], ['READY_FOR_DISPATCH', {}], ['DISPATCHED', { transporter_name: 'E2E UI Transport', vehicle_number: 'E2E-0000' }], ['IN_TRANSIT', {}], ['REACHED_DESTINATION', {}], ['DELIVERED', { proof_path: `${ID(3)}/${shipId}/e2e-ui-pod.pdf` }]]) {
      r = await S.client.rpc('new_ship_advance', { p_shipment_id: shipId, p_to_stage: stage, p_details: d });
      if (r.error) { check(`shipment advance ${stage}`, false, r.error); break; }
    }
    const recv = (acc, rej) => M.client.rpc('new_receive_material', { p_purchase_order_id: A.poId, p_accepted_quantity: acc, p_rejected_quantity: rej, p_rejection_reason: rej ? 'E2E UI moisture' : null, p_quality_grade: '', p_supplier_batch_ref: 'E2E-UI', p_expiry_date: null, p_storage_location: 'E2E UI rack', p_delivery_note: 'E2E UI', p_photo_paths: [] });
    r = await recv(1, 0);
    check('manufacturer receives 1 kg accepted (partial)', !r.error, r.error);

    await sup.page.goto(`${APP}/supplier/order/${A.poId}`, { waitUntil: 'networkidle' });
    check('supplier sees "Generate invoice" for the 1 kg accepted', await waitText(sup.page, /Generate invoice Bills the 1 kg/), (await bodyText(sup.page)).slice(-900));
    await sup.page.getByLabel('Tax rate (%)').fill('5').catch(async () => { const i = sup.page.locator('input'); await i.nth((await i.count()) - 1).fill('5'); });
    await sup.page.waitForTimeout(500);
    const prev1 = (await bodyText(sup.page)).match(/Subtotal (?:Rs\.|₹)\s?([\d,.]+) · tax (?:Rs\.|₹)\s?([\d,.]+) · total (?:Rs\.|₹)\s?([\d,.]+)/);
    await sup.page.getByText('Generate invoice', { exact: true }).last().click();
    await waitText(sup.page, /Invoice generated/, 15000);
    await sleep(1500);
    let { data: invs } = await S.client.from('new_supplier_invoices').select('id,invoice_kind,quantity,subtotal,tax_amount,total_amount,parent_invoice_id').eq('purchase_order_id', A.poId).order('created_at');
    const num = (s) => Number(String(s).replace(/,/g, ''));
    check('invoice preview equals the server bill (ORIGINAL, 1 kg x Rs 5.50 + 5% tax)', prev1 && invs?.length === 1 && invs[0].invoice_kind === 'ORIGINAL' && Number(invs[0].quantity) === 1 && num(prev1[1]) === Number(invs[0].subtotal) && num(prev1[2]) === Number(invs[0].tax_amount) && num(prev1[3]) === Number(invs[0].total_amount), { prev1: prev1?.slice(1), invs });

    // --- more accepted later (0.5 accepted, 0.5 rejected) -> supplementary invoice for only 0.5 kg
    r = await recv(0.5, 0.5);
    check('manufacturer receives the rest: 0.5 kg accepted, 0.5 kg rejected', !r.error, r.error);
    await sup.page.reload({ waitUntil: 'networkidle' });
    check('supplier sees "Generate supplementary invoice" for only 0.5 kg', await waitText(sup.page, /Generate supplementary invoice 0\.5 kg more was accepted/), (await bodyText(sup.page)).slice(-900));
    await sup.page.getByLabel('Tax rate (%)').fill('5').catch(async () => { const i = sup.page.locator('input'); await i.nth((await i.count()) - 1).fill('5'); });
    await sup.page.waitForTimeout(500);
    const prev2 = (await bodyText(sup.page)).match(/Subtotal (?:Rs\.|₹)\s?([\d,.]+) · tax (?:Rs\.|₹)\s?([\d,.]+) · total (?:Rs\.|₹)\s?([\d,.]+)/);
    await sup.page.getByText('Generate supplementary invoice', { exact: true }).last().click();
    await waitText(sup.page, /Supplementary invoice generated/, 15000);
    await sleep(1500);
    ({ data: invs } = await S.client.from('new_supplier_invoices').select('id,invoice_kind,quantity,subtotal,tax_amount,total_amount,parent_invoice_id').eq('purchase_order_id', A.poId).order('created_at'));
    const sup2 = invs?.[1];
    check('supplementary invoice bills only the 0.5 kg; preview equals server bill; linked to the original', invs?.length === 2 && sup2.invoice_kind === 'SUPPLEMENTARY' && sup2.parent_invoice_id === invs[0].id && Number(sup2.quantity) === 0.5 && prev2 && num(prev2[3]) === Number(sup2.total_amount), { prev2: prev2?.slice(1), invs });
    check('original invoice unchanged after the supplementary one', Number(invs?.[0].quantity) === 1 && Number(invs?.[0].total_amount) === num(prev1?.[3] ?? -1), invs?.[0]);
    check('billed quantity equals accepted quantity (1.5 kg); rejected 0.5 kg never billed', invs?.reduce((a, x) => a + Number(x.quantity), 0) === 1.5);
    check('supplier screen: all accepted quantity is invoiced, both invoices labelled', await waitText(sup.page, /All accepted quantity is invoiced/) && /Original/i.test(await bodyText(sup.page)) && /Supplementary/i.test(await bodyText(sup.page)), (await bodyText(sup.page)).slice(-900));
    r = await S.client.rpc('new_supplier_generate_invoice', { p_purchase_order_id: A.poId, p_tax_rate: 5, p_due_date: null, p_notes: 'E2E UI third' });
    check('a third invoice is refused (nothing left to bill)', Boolean(r.error), r);

    // --- manufacturer PO detail lists both invoices
    await mfg.page.goto(`${APP}/manufacturer/newPurchaseOrderDetails?poId=${A.poId}`, { waitUntil: 'networkidle' });
    check('manufacturer PO detail lists Original + Supplementary invoices with the total', await waitText(mfg.page, /Invoices.*Original.*Supplementary.*Total invoiced/), (await bodyText(mfg.page)).slice(0, 1200));
    check('manufacturer PO detail still shows the Razorpay reference', /Razorpay reference pay_[A-Za-z0-9]+/.test(await bodyText(mfg.page)));

    // --- manufacturer PO list
    await mfg.page.goto(`${APP}/manufacturer/newPurchaseOrders`, { waitUntil: 'networkidle' });
    check('manufacturer PO list shows the PO numbers', await waitText(mfg.page, new RegExp(numA)), (await bodyText(mfg.page)).slice(0, 600));

    check('no page errors or Supabase 4xx/5xx on these screens', errors.length === 0, errors.slice(0, 8));
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify({ labels: [`E2E-PAY-UI-${ts}-A`, `E2E-PAY-UI-${ts}-B`], poA: A.poId, poB: B.poId }));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
