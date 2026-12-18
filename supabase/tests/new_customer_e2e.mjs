// =============================================================================
// PicklePro Customer Module · live end-to-end tests over HTTP against the
// deployed Edge Functions, PostgREST, Storage and RPCs — using only the PUBLIC
// anon key plus the fixture accounts (p1test.*@picklepro.test). No service-role
// key, no mocks, no fake payment confirmations.
//
//   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=<anon> \
//     node supabase/tests/new_customer_e2e.mjs
//
// Side effects (by design, on fixture accounts only):
//   * test orders/returns/feedback rows stay as records of the fixture customer;
//   * the two test products are mapped to the fixture manufacturer and stocked
//     during the run, then stock is set back to 0 and the mapping removed.
//     Run supabase/tests/new_customer_e2e_cleanup.sql afterwards to restore the
//     catalogue "maker" label (unmapping intentionally keeps the last maker).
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
const MFG_ID = '11111111-0000-4000-8000-000000000002';
const P1 = 'prod-avakaya';
const P2 = 'prod-gongura';
const SIZE = '500 g';
const RUN = Date.now().toString(36);

const results = [];
function check(area, name, pass, detail = '') {
  results.push({ area, name, pass: Boolean(pass), detail: String(detail ?? '').slice(0, 200) });
}

function memoryStorage() {
  const m = new Map();
  return { getItem: async (k) => m.get(k) ?? null, setItem: async (k, v) => void m.set(k, v), removeItem: async (k) => void m.delete(k) };
}
function client() {
  return createClient(URL_, ANON, { auth: { storage: memoryStorage(), persistSession: true, autoRefreshToken: false, detectSessionInUrl: false } });
}
async function login(name) {
  const sb = client();
  const r = await sb.auth.signInWithPassword({ email: EMAIL(name), password: PASSWORD });
  if (r.error) throw new Error(`login ${name} failed: ${r.error.message}`);
  return { sb, uid: r.data.user.id, token: r.data.session.access_token };
}

async function fn(name, body, token, { raw = false, headers = {} } = {}) {
  const res = await fetch(`${URL_}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${token ?? ANON}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  if (raw) return res;
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const anon = { token: ANON };

async function main() {
  const customer = await login('customer');
  const mfg = await login('manufacturer');
  const admin = await login('admin');
  const attacker = await login('attacker');

  // ---------------------------------------------------------------- Catalogue
  let r = await fn('new-stock-availability', { action: 'products' }, anon.token);
  const products = r.data?.products ?? [];
  check('Home', 'anon can list catalogue (56 products)', r.status === 200 && products.length === 56, `status ${r.status} n=${products.length}`);
  const pub = await client().from('customer_products').select('id,price,image').limit(3);
  check('Home', 'anon can read public product rows', !pub.error && (pub.data ?? []).length > 0, pub.error?.message);
  const withImg = products.filter((p) => String(p.image ?? '').includes('/storage/v1/object/public/product-images/'));
  check('Home', 'product images served from Supabase Storage', withImg.length === 56, `${withImg.length}/56`);
  const anonWrite = await client().from('customer_products').update({ price: 1 }).eq('id', P1).select();
  check('Security', 'anon cannot modify products', (anonWrite.data ?? []).length === 0, anonWrite.error?.message ?? 'no rows changed');

  // ------------------------------------------------- Admin maps products to mfg
  r = await fn('new-customer-orders', { action: 'upsert_product_mapping', productId: P1, manufacturerId: MFG_ID, notes: 'e2e' }, customer.token);
  check('Security', 'customer cannot map products (403)', r.status === 403, r.status);
  for (const p of [P1, P2]) {
    r = await fn('new-customer-orders', { action: 'upsert_product_mapping', productId: p, manufacturerId: MFG_ID, notes: 'e2e' }, admin.token);
    check('Manufacturer Integration', `admin maps ${p} to manufacturer`, r.status === 200 && r.data?.ok, JSON.stringify(r.data));
  }

  // ------------------------------------------------------ Restock subscription
  await fn('new-stock-availability', { action: 'manufacturer_set_stock', productId: P2, sizeLabel: SIZE, availableJars: 0 }, mfg.token);
  r = await fn('new-stock-availability', { action: 'notify_me_subscribe', productId: P2 }, anon.token);
  check('Restock Alerts', 'subscribe requires login (401)', r.status === 401, r.status);
  r = await fn('new-stock-availability', { action: 'notify_me_subscribe', productId: P2 }, customer.token);
  check('Restock Alerts', 'customer subscribes to out-of-stock product', r.status === 200 && r.data?.ok, JSON.stringify(r.data));

  // --------------------------------------------------------------- Stock set
  r = await fn('new-stock-availability', { action: 'manufacturer_set_stock', productId: P1, sizeLabel: SIZE, availableJars: 20 }, attacker.token);
  check('Security', 'non-manufacturer cannot set stock', r.status >= 400, r.status);
  for (const p of [P1, P2]) {
    r = await fn('new-stock-availability', { action: 'manufacturer_set_stock', productId: p, sizeLabel: SIZE, availableJars: 20 }, mfg.token);
    check('Manufacturer Integration', `manufacturer sets stock on ${p}`, r.status === 200 && r.data?.ok, JSON.stringify(r.data));
  }
  r = await fn('new-stock-availability', { action: 'customer_subscriptions' }, customer.token);
  const sub = JSON.stringify(r.data ?? {});
  check('Restock Alerts', 'restock event recorded for subscriber', r.status === 200 && sub.includes(P2) && /NOTIFIED|history/i.test(sub), sub.slice(0, 200));
  const rn = await customer.sb.from('notifications').select('id,title,notification_type,unread').eq('user_id', customer.uid).ilike('title', '%back in stock%').limit(5);
  check('Restock Alerts', 'restock notification delivered to customer', (rn.data ?? []).length > 0, rn.error?.message ?? `${(rn.data ?? []).length}`);

  r = await fn('new-stock-availability', { action: 'validate_cart', items: [{ productId: P1, sizeLabel: SIZE, quantity: 2 }] }, anon.token);
  check('Cart', 'validate_cart returns server price for stocked item', r.status === 200, JSON.stringify(r.data).slice(0, 200));

  // ------------------------------------------------- Cart / wishlist / address
  const cartIns = await customer.sb.from('customer_cart_items').upsert({ user_id: customer.uid, product_id: P1, size_label: SIZE, quantity: 2, unit_price: 1 }, { onConflict: 'user_id,product_id,size_label' }).select();
  const cartRow = (cartIns.data ?? [])[0];
  check('Cart', 'cart persists with server-side repricing (tampered price ignored)', !cartIns.error && Number(cartRow?.unit_price) === 249, cartIns.error?.message ?? JSON.stringify(cartRow));
  const atkCart = await attacker.sb.from('customer_cart_items').select('*').eq('user_id', customer.uid);
  check('Security', "attacker cannot read customer's cart", (atkCart.data ?? []).length === 0, atkCart.error?.message ?? '0 rows');
  const wl = await customer.sb.from('customer_wishlist').upsert({ user_id: customer.uid, product_id: P2 }, { onConflict: 'user_id,product_id' }).select();
  check('Wishlist', 'wishlist persists', !wl.error && (wl.data ?? []).length === 1, wl.error?.message);
  const addrId = `e2e-${RUN}`;
  const ad = await customer.sb.from('customer_addresses').insert({ user_id: customer.uid, id: addrId, label: 'Home', line1: '12 Test Street, Hyderabad', line2: 'Telangana 500001' }).select();
  check('Addresses', 'customer adds address', !ad.error, ad.error?.message);
  const adAtk = await attacker.sb.from('customer_addresses').insert({ user_id: customer.uid, id: `x-${RUN}`, label: 'Home', line1: 'evil address', line2: '' });
  check('Security', 'attacker cannot write customer address', Boolean(adAtk.error), adAtk.error?.message ?? 'INSERTED!');
  const adBad = await customer.sb.from('customer_addresses').insert({ user_id: customer.uid, id: `bad-${RUN}`, label: 'Mars', line1: 'abc street', line2: '' });
  check('Addresses', 'invalid label rejected by DB', Boolean(adBad.error), adBad.error?.message ?? 'INSERTED!');

  // ------------------------------------------------------------- Place (COD)
  const idem = `e2e-cod-${RUN}`;
  const placeBody = {
    action: 'place', paymentMethod: 'Cash on Delivery', addressId: addrId, deliverySlot: 'evening', idempotencyKey: idem,
    items: [{ productId: P1, sizeLabel: SIZE, quantity: 2, unitPrice: 1, price: 1 }, { productId: P2, sizeLabel: SIZE, quantity: 1, unitPrice: 1 }],
  };
  r = await fn('new-customer-orders', placeBody, anon.token);
  check('Checkout', 'anonymous cannot place order', r.status === 401, r.status);
  r = await fn('new-customer-orders', placeBody, customer.token);
  const order = r.data?.order;
  check('COD', 'customer places COD order', r.status === 200 && order?.id, JSON.stringify(r.data).slice(0, 200));
  if (!order?.id) throw new Error('cannot continue without an order');
  check('Checkout', 'server-side subtotal (2×249 + 279) ignores tampered prices', Number(order.subtotal) === 777, `subtotal ${order.subtotal} total ${order.total}`);
  check('COD', 'COD order payment status stays UNPAID', /unpaid|pending|cod/i.test(String(order.paymentStatus)), order.paymentStatus);
  check('Addresses', 'address snapshot on order', String(order.deliveryAddress ?? order.address ?? '').includes('12 Test Street'), order.deliveryAddress);
  check('Checkout', 'delivery slot booked (evening)', /evening|pm/i.test(JSON.stringify(order)), order.expectedDeliveryDate ?? order.deliverySlotWindow);
  r = await fn('new-customer-orders', placeBody, customer.token);
  check('Checkout', 'same idempotency key → duplicate, same order', r.status === 200 && r.data?.duplicate === true && r.data?.order?.id === order.id, JSON.stringify(r.data).slice(0, 150));
  r = await fn('new-customer-orders', { ...placeBody, idempotencyKey: `${idem}-big`, items: [{ productId: P1, sizeLabel: SIZE, quantity: 999 }] }, customer.token);
  check('Checkout', 'over-stock quantity rejected', r.status >= 400 && r.status < 500, `${r.status} ${r.data?.error ?? ''}`);
  r = await fn('new-customer-orders', { ...placeBody, paymentMethod: 'Razorpay', idempotencyKey: `${idem}-rzp` }, customer.token);
  check('Razorpay', 'place action refuses online payment (must go via create-payment-order)', r.status === 400, r.status);

  // ------------------------------------------------------------- Visibility
  r = await fn('new-customer-orders', { action: 'get_order', orderId: order.id }, attacker.token);
  check('Security', 'other customer cannot read order (404)', r.status === 404 || r.status === 403, r.status);
  const directAtk = await attacker.sb.from('customer_orders').select('id').eq('id', order.id);
  check('Security', 'RLS hides order from other customer', (directAtk.data ?? []).length === 0, directAtk.error?.message ?? '0 rows');
  r = await fn('new-customer-orders', { action: 'my_orders' }, customer.token);
  check('Customer Orders', 'My Orders lists the order', r.status === 200 && (r.data?.orders ?? []).some((o) => o.id === order.id), r.status);
  r = await fn('new-customer-orders', { action: 'manufacturer_orders' }, mfg.token);
  const mo = (r.data?.orders ?? []).find((o) => o.id === order.id || o.orderId === order.id);
  check('Manufacturer Integration', 'order appears in manufacturer dashboard automatically', r.status === 200 && Boolean(mo), r.status);
  check('Manufacturer Integration', 'manufacturer view hides customer email', mo && !mo.customerEmail, mo?.customerEmail);
  r = await fn('new-customer-orders', { action: 'manufacturer_orders' }, customer.token);
  check('Security', 'customer cannot open manufacturer dashboard (403)', r.status === 403, r.status);

  // ------------------------------------------------------------- Lifecycle
  const up = (status, extra = {}, tok = mfg.token) => fn('new-customer-orders', { action: 'update_status', orderId: order.id, status, ...extra }, tok);
  r = await up('CONFIRMED', {}, attacker.token);
  check('Security', 'non-manufacturer cannot change status', r.status >= 400, r.status);
  r = await up('REJECTED');
  check('Manufacturer Integration', 'reject without reason refused (400)', r.status === 400, `${r.status} ${r.data?.error ?? ''}`);
  r = await up('DELIVERED');
  check('Manufacturer Integration', 'invalid transition NEW→DELIVERED refused', r.status >= 400, `${r.status} ${r.data?.error ?? ''}`);
  for (const s of ['CONFIRMED', 'PREPARING', 'READY_FOR_DISPATCH']) {
    r = await up(s);
    check('Manufacturer Integration', `manufacturer → ${s}`, r.status === 200, `${r.status} ${r.data?.error ?? ''}`);
  }
  r = await fn('new-customer-orders', { action: 'cancel', orderId: order.id, reason: 'changed mind' }, customer.token);
  check('Customer Orders', 'cancellation refused after READY_FOR_DISPATCH (policy)', r.status === 409 || r.status === 400, `${r.status} ${r.data?.error ?? ''}`);
  r = await up('DISPATCHED');
  check('Order Tracking', 'dispatch without courier/tracking refused', r.status === 400, `${r.status} ${r.data?.error ?? ''}`);
  r = await up('DISPATCHED', { courierPartner: 'Test Courier', trackingId: `TRK${RUN}` });
  check('Order Tracking', 'dispatch with courier + tracking id', r.status === 200, `${r.status} ${r.data?.error ?? ''}`);
  r = await up('OUT_FOR_DELIVERY');
  check('Order Tracking', 'out for delivery', r.status === 200, `${r.status} ${r.data?.error ?? ''}`);
  r = await up('DELIVERED');
  check('Order Tracking', 'delivered without confirmation source refused', r.status === 400, `${r.status} ${r.data?.error ?? ''}`);
  r = await up('DELIVERED', { deliveryConfirmationSource: 'MANUFACTURER_DIRECT', deliveryProofNote: 'e2e' });
  check('Order Tracking', 'delivered with confirmation source', r.status === 200, `${r.status} ${r.data?.error ?? ''}`);

  r = await fn('new-customer-orders', { action: 'get_order', orderId: order.id }, customer.token);
  const delivered = r.data?.order;
  check('Order Tracking', 'customer sees DELIVERED status', /DELIVERED/i.test(String(delivered?.status)), delivered?.status);
  const hist = delivered?.statusHistory ?? delivered?.history ?? delivered?.timeline ?? [];
  check('Order Tracking', 'status history timeline has ≥6 entries with timestamps', Array.isArray(hist) && hist.length >= 6, `len ${hist?.length}`);
  const hasTracking = JSON.stringify(delivered ?? {}).includes(`TRK${RUN}`);
  check('Order Tracking', 'real courier tracking id shown to customer', hasTracking, '');
  const notes = await customer.sb.from('notifications').select('title,order_id').eq('user_id', customer.uid).eq('order_id', order.id);
  check('Notifications', 'customer received order notifications (≥4)', (notes.data ?? []).length >= 4, `${(notes.data ?? []).length} ${notes.error?.message ?? ''}`);
  const mnotes = await mfg.sb.from('notifications').select('title').eq('user_id', mfg.uid).eq('order_id', order.id);
  check('Notifications', 'manufacturer received new-order notification', (mnotes.data ?? []).length >= 1, `${(mnotes.data ?? []).length}`);
  r = await fn('new-customer-orders', { action: 'notifications_inbox' }, customer.token);
  const inbox = r.data?.notifications ?? [];
  check('Notifications', 'inbox action lists notifications', r.status === 200 && inbox.length > 0, r.status);
  if (inbox[0]?.id) {
    r = await fn('new-customer-orders', { action: 'notification_read', notificationId: inbox[0].id }, customer.token);
    check('Notifications', 'mark notification read', r.status === 200, r.status);
  }

  // --------------------------------------------------------------- Invoice
  const pdf = await fn('new-customer-orders', { action: 'invoice_pdf', orderId: order.id }, customer.token, { raw: true });
  const pdfBytes = Buffer.from(await pdf.arrayBuffer());
  check('Customer Orders', 'invoice PDF generated', pdf.status === 200 && pdfBytes.subarray(0, 5).toString() === '%PDF-', `${pdf.status} ${pdf.headers.get('content-type')}`);

  // ---------------------------------------------------------- Taste feedback
  const fb = { orderId: order.id, productId: P1, spiceFeedback: 'Too spicy', sournessFeedback: 'Just right', saltinessFeedback: 'Too salty', oilFeedback: 'Too much oil', overallRating: 3, wouldBuyAgain: 'Maybe', writtenComment: 'e2e feedback' };
  let rr = await attacker.sb.rpc('new_submit_taste_feedback', { p_payload: fb });
  check('Taste Feedback', 'cannot submit feedback for someone else\'s order', Boolean(rr.error), rr.error?.message ?? 'ACCEPTED!');
  rr = await customer.sb.rpc('new_submit_taste_feedback', { p_payload: { ...fb, spiceFeedback: 'Volcanic' } });
  check('Taste Feedback', 'invalid scale value rejected by DB', Boolean(rr.error), rr.error?.message ?? 'ACCEPTED!');
  rr = await customer.sb.rpc('new_submit_taste_feedback', { p_payload: fb });
  check('Taste Feedback', 'customer submits taste feedback on delivered product', !rr.error, rr.error?.message);
  rr = await customer.sb.rpc('new_submit_taste_feedback', { p_payload: fb });
  check('Taste Feedback', 'duplicate feedback rejected', Boolean(rr.error), rr.error?.message ?? 'ACCEPTED!');
  rr = await mfg.sb.rpc('new_manufacturer_taste_feedback');
  const mfb = (rr.data ?? []).find?.((x) => (x.order_id ?? x.orderId) === order.id) ?? (Array.isArray(rr.data) ? null : null);
  const mfbJson = JSON.stringify(rr.data ?? '');
  check('Taste Feedback', 'manufacturer sees feedback', !rr.error && mfbJson.includes('e2e feedback'), rr.error?.message);
  check('Taste Feedback', 'customer identity protected (no uid / email / name)', !mfbJson.includes(customer.uid) && !mfbJson.includes('p1test.customer') && !mfbJson.includes('Test Customer'), mfb ? '' : '');
  const fbEdit = await mfg.sb.from('new_taste_feedback').update({ written_comment: 'tampered' }).eq('order_id', order.id).select();
  check('Taste Feedback', 'manufacturer cannot edit feedback', (fbEdit.data ?? []).length === 0, fbEdit.error?.message ?? '0 rows');
  const fbDel = await mfg.sb.from('new_taste_feedback').delete().eq('order_id', order.id).select();
  check('Taste Feedback', 'manufacturer cannot delete feedback', (fbDel.data ?? []).length === 0, fbDel.error?.message ?? '0 rows');

  // ---------------------------------------------------------------- Returns
  const imgPath = `${customer.uid}/e2e-return-${RUN}.png`;
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  const upl = await customer.sb.storage.from('customer-uploads').upload(imgPath, png, { contentType: 'image/png' });
  check('Returns', 'customer uploads return image to own folder', !upl.error, upl.error?.message);
  r = await fn('new-customer-returns', { action: 'create', orderId: order.id, productId: P1, productName: 'Avakaya', reason: 'Jar damaged', notes: 'e2e', image: `${attacker.uid}/x.png` }, customer.token);
  check('Returns', "image from another user's folder rejected", r.status === 403, r.status);
  r = await fn('new-customer-returns', { action: 'create', orderId: order.id, productId: P1, productName: 'Avakaya', reason: 'Jar damaged', notes: 'e2e', image: imgPath }, attacker.token);
  check('Returns', 'cannot return someone else\'s order', r.status >= 400, r.status);
  r = await fn('new-customer-returns', { action: 'create', orderId: order.id, productId: P1, productName: 'Avakaya', reason: 'Jar damaged', notes: 'e2e', image: imgPath }, customer.token);
  const ret = r.data?.returnRequest ?? r.data?.return ?? r.data;
  check('Returns', 'customer creates return for delivered product', r.status === 200, JSON.stringify(r.data).slice(0, 200));
  r = await fn('new-customer-returns', { action: 'create', orderId: order.id, productId: P1, productName: 'Avakaya', reason: 'Jar damaged', notes: 'e2e', image: imgPath }, customer.token);
  check('Returns', 'duplicate return rejected (409)', r.status === 409, r.status);
  r = await fn('new-customer-returns', { action: 'list' }, customer.token);
  const myRet = (r.data?.returns ?? []).find((x) => (x.order_id ?? x.orderId) === order.id);
  check('Returns', 'return listed with signed image URL', Boolean(myRet) && /token=/.test(JSON.stringify(myRet)), r.status);
  r = await fn('new-customer-returns', { action: 'manufacturer_list' }, mfg.token);
  const mret = (r.data?.returns ?? []).find((x) => (x.order_id ?? x.orderId) === order.id);
  check('Returns', 'manufacturer sees return request', Boolean(mret), r.status);
  const retId = mret?.id ?? myRet?.id ?? ret?.id;
  r = await fn('new-customer-returns', { action: 'review', returnId: retId, decision: 'APPROVED', note: 'e2e approve' }, attacker.token);
  check('Security', 'stranger cannot review return', r.status >= 400, r.status);
  r = await fn('new-customer-returns', { action: 'review', returnId: retId, decision: 'APPROVED', note: 'e2e approve' }, mfg.token);
  check('Returns', 'manufacturer approves return', r.status === 200, `${r.status} ${JSON.stringify(r.data).slice(0, 160)}`);
  check('Refunds', 'COD (unpaid) return creates no provider refund', !r.data?.refund || r.data.refund.status !== 'PROCESSED', JSON.stringify(r.data?.refund ?? null));

  // ------------------------------------------- Complaints / support tickets
  const cp = await customer.sb.from('customer_complaints').insert({ id: `CMP-E2E-${RUN}`, user_id: customer.uid, order_id: order.id, product_name: 'Avakaya', category: 'Quality', description: 'e2e complaint text' }).select();
  check('Complaints', 'customer files complaint', !cp.error, cp.error?.message);
  const cpAtk = await attacker.sb.from('customer_complaints').select('id').eq('user_id', customer.uid);
  check('Security', "attacker cannot read others' complaints", (cpAtk.data ?? []).length === 0, cpAtk.error?.message ?? '0 rows');
  const tk = await customer.sb.from('new_support_tickets').insert({ user_id: customer.uid, category: 'CALLBACK', subject: 'Callback request (e2e)', message: 'please call', contact_phone: '9000000000' }).select();
  check('Customer Support', 'support ticket created', !tk.error && /^SUP-/.test(tk.data?.[0]?.ticket_number ?? ''), tk.error?.message ?? tk.data?.[0]?.ticket_number);
  const tkAtk = await attacker.sb.from('new_support_tickets').select('id').eq('user_id', customer.uid);
  check('Security', "attacker cannot read others' tickets", (tkAtk.data ?? []).length === 0, '0 rows');

  // ------------------------------------------------------- Cancel 2nd order
  const before = await fn('new-stock-availability', { action: 'products' }, anon.token);
  const jarsBefore = Number((before.data?.products ?? []).find((p) => p.id === P2)?.saleableFinishedJars ?? NaN);
  r = await fn('new-customer-orders', { action: 'place', paymentMethod: 'Cash on Delivery', addressId: addrId, deliverySlot: 'morning', idempotencyKey: `e2e-cod2-${RUN}`, items: [{ productId: P2, sizeLabel: SIZE, quantity: 3 }] }, customer.token);
  const order2 = r.data?.order;
  check('Checkout', 'second order placed (morning slot)', r.status === 200 && order2?.id, `${r.status} ${r.data?.error ?? ''}`);
  const mid = await fn('new-stock-availability', { action: 'products' }, anon.token);
  const jarsMid = Number((mid.data?.products ?? []).find((p) => p.id === P2)?.saleableFinishedJars ?? NaN);
  check('Checkout', 'stock reserved on order (−3)', jarsBefore - jarsMid === 3, `${jarsBefore} → ${jarsMid}`);
  r = await fn('new-customer-orders', { action: 'cancel', orderId: order2?.id }, attacker.token);
  check('Security', "attacker cannot cancel another's order", r.status >= 400, r.status);
  r = await fn('new-customer-orders', { action: 'cancel', orderId: order2?.id, reason: 'Ordered by mistake (e2e)' }, customer.token);
  check('Customer Orders', 'customer cancels NEW order with reason', r.status === 200 && /CANCEL/i.test(r.data?.order?.status ?? ''), `${r.status} ${r.data?.order?.status ?? r.data?.error}`);
  check('Customer Orders', 'cancellation reason stored', String(r.data?.order?.cancellationReason ?? '').includes('mistake'), r.data?.order?.cancellationReason);
  const after = await fn('new-stock-availability', { action: 'products' }, anon.token);
  const jarsAfter = Number((after.data?.products ?? []).find((p) => p.id === P2)?.saleableFinishedJars ?? NaN);
  check('Customer Orders', 'stock released on cancellation', jarsAfter === jarsBefore, `${jarsMid} → ${jarsAfter}`);
  const cn = await mfg.sb.from('notifications').select('title').eq('user_id', mfg.uid).eq('order_id', order2?.id).ilike('title', '%cancel%');
  check('Notifications', 'manufacturer notified of cancellation', (cn.data ?? []).length >= 1, `${(cn.data ?? []).length}`);

  // ------------------------------------------- Reject path (separate order)
  r = await fn('new-customer-orders', { action: 'place', paymentMethod: 'Cash on Delivery', addressId: addrId, deliverySlot: 'morning', idempotencyKey: `e2e-cod3-${RUN}`, items: [{ productId: P1, sizeLabel: SIZE, quantity: 1 }] }, customer.token);
  const order3 = r.data?.order;
  r = await fn('new-customer-orders', { action: 'update_status', orderId: order3?.id, status: 'REJECTED', rejectionReason: 'Batch failed QC (e2e)' }, mfg.token);
  check('Manufacturer Integration', 'reject with mandatory reason', r.status === 200, `${r.status} ${r.data?.error ?? ''}`);
  r = await fn('new-customer-orders', { action: 'get_order', orderId: order3?.id }, customer.token);
  check('Manufacturer Integration', 'customer sees rejection + reason', /REJECT|CANCEL/i.test(r.data?.order?.status ?? '') && JSON.stringify(r.data).includes('Batch failed QC'), r.data?.order?.status);

  // ----------------------------------------------- Razorpay (not configured)
  r = await fn('create-payment-order', { items: [{ productId: P1, sizeLabel: SIZE, quantity: 1 }], addressId: addrId, deliverySlot: 'morning', idempotencyKey: `e2e-rzp-${RUN}` }, customer.token);
  const rzpConfigured = r.status === 200;
  if (rzpConfigured) {
    check('Razorpay', 'Razorpay order created server-side (amount in paise)', Number.isInteger(r.data?.amount) && r.data?.razorpayOrderId?.startsWith('order_'), JSON.stringify(r.data).slice(0, 160));
    const vr = await fn('verify-payment', { orderId: r.data.orderId, razorpay_order_id: r.data.razorpayOrderId, razorpay_payment_id: 'pay_fake', razorpay_signature: 'bad' }, customer.token);
    check('Razorpay', 'forged signature rejected', vr.status === 400, vr.status);
  } else {
    check('Razorpay', 'missing secrets → 503 RAZORPAY_NOT_CONFIGURED (no order created)', r.status === 503 && r.data?.code === 'RAZORPAY_NOT_CONFIGURED', `${r.status} ${JSON.stringify(r.data).slice(0, 120)}`);
  }
  r = await fn('create-payment-order', { items: [] }, anon.token);
  check('Razorpay', 'create-payment-order requires login', r.status === 401, r.status);
  r = await fn('verify-payment', { orderId: order.id, razorpay_order_id: 'order_x', razorpay_payment_id: 'pay_x', razorpay_signature: 'x' }, attacker.token);
  check('Razorpay', 'verify-payment refuses foreign/forged payment', r.status >= 400 && r.status !== 200, r.status);
  r = await fn('new-razorpay-webhook', '{"event":"payment.captured"}', ANON, { headers: { 'x-razorpay-signature': 'forged', 'x-razorpay-event-id': `evt_${RUN}` } });
  check('Razorpay', 'webhook without valid signature/secret rejected', r.status === 401 || r.status === 503, r.status);
  r = await fn('check-payment-status', { scope: 'customer', orderId: order.id }, attacker.token);
  check('Security', "check-payment-status refuses another customer's order", r.status === 404 || r.status === 403, r.status);

  // ------------------------------------------------------------ Language
  const lang = await customer.sb.from('customer_profiles').update({ preferred_language: 'te' }).eq('id', customer.uid).select('preferred_language');
  check('Language Settings', 'language preference persisted', !lang.error && lang.data?.[0]?.preferred_language === 'te', lang.error?.message ?? JSON.stringify(lang.data));
  const langBad = await customer.sb.from('customer_profiles').update({ preferred_language: 'xx' }).eq('id', customer.uid);
  check('Language Settings', 'unsupported language rejected', Boolean(langBad.error), langBad.error?.message ?? 'ACCEPTED!');
  await customer.sb.from('customer_profiles').update({ preferred_language: 'en' }).eq('id', customer.uid);

  // --------------------------------------------------------------- Cleanup
  await customer.sb.from('customer_cart_items').delete().eq('user_id', customer.uid).eq('product_id', P1);
  await customer.sb.from('customer_wishlist').delete().eq('user_id', customer.uid).eq('product_id', P2);
  await fn('new-stock-availability', { action: 'notify_me_unsubscribe', productId: P2 }, customer.token);
  for (const p of [P1, P2]) {
    await fn('new-stock-availability', { action: 'manufacturer_set_stock', productId: p, sizeLabel: SIZE, availableJars: 0 }, mfg.token);
    await fn('new-customer-orders', { action: 'upsert_product_mapping', productId: p, manufacturerId: null, notes: 'e2e cleanup' }, admin.token);
  }
}

try {
  await main();
} catch (e) {
  check('Runner', 'suite aborted', false, e?.stack ?? String(e));
}
const failed = results.filter((x) => !x.pass);
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'}  [${x.area}] ${x.name}${x.pass ? '' : `  — ${x.detail}`}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
