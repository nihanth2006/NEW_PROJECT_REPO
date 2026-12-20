// =============================================================================
// PicklePro Customer Module · browser smoke test of the BUILT web app against
// live Supabase (fixture customer only). Checks that screens actually talk to
// the backend — not just that pages load.
//
//   1. EXPO_PUBLIC_SUPABASE_URL=... EXPO_PUBLIC_SUPABASE_ANON_KEY=... \
//        npx expo export --platform web --output-dir <dir>
//   2. serve <dir> with an index.html fallback on APP_URL (e.g. http://localhost:8790)
//   3. APP_URL=... SUPABASE_URL=... SUPABASE_ANON_KEY=... node supabase/tests/new_customer_ui_smoke.mjs
// =============================================================================
import { createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const APP = process.env.APP_URL;
const URL_ = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const SHOTS = process.env.SHOT_DIR || '.';
const ref = new URL(URL_).host.split('.')[0];

const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 220) });

const sb = createClient(URL_, ANON, { auth: { persistSession: false } });
const { data: login, error: loginErr } = await sb.auth.signInWithPassword({ email: 'p1test.customer@picklepro.test', password: 'Phase1Test!234' });
if (loginErr) throw loginErr;
const uid = login.user.id;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
await context.addInitScript(([key, value]) => { localStorage.setItem(key, value); }, [`sb-${ref}-auth-token`, JSON.stringify(login.session)]);
const page = await context.newPage();
const calls = [];
page.on('request', (r) => { if (r.url().includes(URL_)) calls.push(`${r.method()} ${r.url().replace(URL_, '')}`); });
const consoleErrors = [];
page.on('pageerror', (e) => consoleErrors.push(e.message));

// --- Explore: live catalogue + storage images
await page.goto(`${APP}/customer/explore`, { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
check('Explore calls new-stock-availability (live availability)', calls.some((c) => c.includes('/functions/v1/new-stock-availability')), calls.filter((c) => c.includes('functions')).join(' | '));
check('App hydrates catalogue from customer_products', calls.some((c) => c.includes('/rest/v1/customer_products')), '');
const storageImgs = await page.$$eval('img', (els) => els.map((e) => e.getAttribute('src') || '').filter((s) => s.includes('/storage/v1/object/public/product-images/')).length);
check('Product images rendered from Supabase Storage', storageImgs > 0, `${storageImgs} storage <img>`);
await page.screenshot({ path: `${SHOTS}/ui_explore.png` });

// --- Support: callback creates a real ticket
const before = await sb.from('new_support_tickets').select('id', { count: 'exact', head: true }).eq('user_id', uid);
await page.goto(`${APP}/customer/support`, { waitUntil: 'networkidle' });
await page.getByText('Request callback', { exact: true }).click();
const toastSeen = await page.getByText(/Callback request SUP-\d+ created/).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
await page.waitForTimeout(1000);
const after = await sb.from('new_support_tickets').select('id', { count: 'exact', head: true }).eq('user_id', uid);
check('Support "Request callback" inserts new_support_tickets row', (after.count ?? 0) === (before.count ?? 0) + 1, `${before.count} → ${after.count}`);
check('Support shows the real ticket number', toastSeen, '');
await page.screenshot({ path: `${SHOTS}/ui_support.png` });

// --- Taste feedback: submit for a delivered product not yet reviewed
const { data: delivered } = await sb.from('new_manufacturer_order_fulfillments').select('order_id').eq('fulfillment_status', 'DELIVERED');
const deliveredIds = (delivered ?? []).map((d) => d.order_id);
const { data: items } = deliveredIds.length ? await sb.from('order_items').select('order_id,product_id,product_name,size_label').in('order_id', deliveredIds) : { data: [] };
const { data: done } = await sb.from('new_taste_feedback').select('order_id,product_id');
const target = (items ?? []).find((i) => !(done ?? []).some((d) => d.order_id === i.order_id && d.product_id === i.product_id));
if (!target) {
  console.log('SKIP  Taste feedback UI submit — no delivered, un-reviewed product left (run new_customer_e2e.mjs to create one)');
} else {
  await page.goto(`${APP}/customer/taste-feedback?orderId=${encodeURIComponent(target.order_id)}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await page.getByText(`${target.product_name} · ${target.size_label}`, { exact: true }).first().click();
  await page.getByText('Too spicy', { exact: true }).first().click();
  const review = page.getByText(/Review/).last();
  await review.click();
  await page.waitForTimeout(800);
  await page.getByText('Confirm & Submit', { exact: true }).click();
  await page.waitForTimeout(4000);
  const { data: row } = await sb.from('new_taste_feedback').select('id,spice_feedback').eq('order_id', target.order_id).eq('product_id', target.product_id).maybeSingle();
  check('Taste feedback screen writes via new_submit_taste_feedback', row && row.spice_feedback === 'Too spicy', JSON.stringify(row));
  check('Success screen shows the server id', row ? (await page.getByText(`Report ID: ${row.id}`).count()) > 0 : false, '');
  await page.screenshot({ path: `${SHOTS}/ui_taste_feedback.png` });
}

check('No uncaught page errors', consoleErrors.length === 0, consoleErrors.join(' | '));
await browser.close();
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : `  — ${r.detail}`}`);
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
