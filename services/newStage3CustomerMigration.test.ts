import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readFile(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('Stage 3.1 & Phase 6: Express server.ts is decommissioned and all 9 Razorpay functions remain intact', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'server.ts')), false, 'Express server.ts must be decommissioned in Phase 6');

  const existingRazorpayFns = [
    'create-payment-order',
    'verify-payment',
    'check-payment-status',
    'get-b2b-payment-data',
    'create-b2b-payment-request',
    'get-b2b-checkout-config',
    'verify-b2b-payment',
    'cancel-b2b-payment-request',
    'mark-b2b-payment-failed',
  ];
  for (const fn of existingRazorpayFns) {
    assert.equal(
      fs.existsSync(path.join(ROOT, 'supabase/functions', fn, 'index.ts')),
      true,
      `Existing Razorpay Edge Function ${fn} must remain intact`
    );
  }

  assert.equal(
    fs.existsSync(path.join(ROOT, 'supabase/functions/razorpay-webhook')),
    false,
    'No Razorpay webhook Edge Function may be introduced without approval'
  );
});


test('Customer frontend services route exclusively through Supabase Edge client with zero Express /api/* calls', () => {
  const customerServices = [
    'services/newCustomerOrderService.ts',
    'services/newReturnTicketService.ts',
    'services/newOutOfStockService.ts',
    'services/newSupabaseEdgeClient.ts',
  ];

  for (const rel of customerServices) {
    const src = readFile(rel);
    const codeOnly = src
      .split('\n')
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      .join('\n');

    assert.equal(/['"`]\/api\//.test(codeOnly), false, `${rel} must not call Express /api/* routes`);
    assert.equal(
      /(?:process\.env|import\.meta\.env)\s*(?:\.\s*|\[\s*['"`])(SUPABASE_SERVICE_ROLE_KEY|RAZORPAY_KEY_SECRET|GEMINI_API_KEY)\b/.test(
        codeOnly
      ),
      false,
      `${rel} must never access server-side secrets`
    );
  }

  assert.equal(readFile('services/newCustomerOrderService.ts').includes("'new-customer-orders'"), true);
  assert.equal(readFile('services/newReturnTicketService.ts').includes("'new-customer-returns'"), true);
  assert.equal(readFile('services/newOutOfStockService.ts').includes("'new-stock-availability'"), true);
});



test('new-stock-availability enforces internal JWT on customer Notify Me mutations and bounds cart validation', () => {
  const src = readFile('supabase/functions/new-stock-availability/index.ts');

  assert.equal(src.includes('action === "products"'), true);
  assert.equal(src.includes('action === "validate_cart"'), true);
  assert.equal(src.includes('body.items.slice(0, 100)'), true);
  assert.equal(src.includes('action === "customer_subscriptions"'), true);
  assert.equal(src.includes('action === "notify_me_subscribe"'), true);
  assert.equal(src.includes('action === "notify_me_unsubscribe"'), true);
  const authMatches = src.match(/authenticateRequestUser\(req\)/g) ?? [];
  assert.ok(authMatches.length >= 3, 'All 3 customer Notify Me actions must verify Supabase JWT internally');
});

