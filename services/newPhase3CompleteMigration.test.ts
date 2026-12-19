import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

function readText(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function collectFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

test('Phase 3 & Phase 6: Express server.ts is decommissioned, all 9 Razorpay functions, and 3 payment shared modules are preserved without webhook', () => {
  assert.equal(existsSync(join(ROOT, 'server.ts')), false, 'server.ts must be decommissioned in Phase 6');

  const razorpayFns = [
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
  for (const fn of razorpayFns) {
    assert.equal(existsSync(join(ROOT, `supabase/functions/${fn}/index.ts`)), true, `Missing ${fn}`);
  }
  for (const shared of ['razorpay.ts', 'customerOrders.ts', 'b2bPayments.ts', 'newSupabaseAuth.ts']) {
    assert.equal(existsSync(join(ROOT, `supabase/functions/_shared/${shared}`)), true, `Missing _shared/${shared}`);
  }
  assert.equal(existsSync(join(ROOT, 'supabase/functions/razorpay-webhook')), false, 'Webhook must not exist');
});

test('Phase 3 Global: Zero active Express /api/* calls and zero secret keys in frontend source', () => {
  const dirs = ['app', 'components', 'services', 'store', 'data', 'hooks', 'lib'];
  const files = dirs.flatMap((d) => collectFiles(join(ROOT, d), ['.ts', '.tsx'])).filter((f) => !f.endsWith('.test.ts'));
  assert.ok(files.length > 50, 'Expected frontend source files to be scanned');

  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    // Strip single-line & block comments before checking for live /api/* strings
    const uncommented = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(
      uncommented,
      /['"`]\/api\/[a-zA-Z0-9_/:.-]+['"`]/,
      `Active Express /api/* call found in ${file}`
    );
    if (!file.endsWith('newRazorpayHelpers.ts')) {
      assert.doesNotMatch(
        uncommented,
        /SUPABASE_SERVICE_ROLE_KEY|RAZORPAY_KEY_SECRET/,
        `Server-side secret identifier leaked into frontend file ${file}`
      );
    }
    assert.doesNotMatch(
      uncommented,
      /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[^'"]*service_role/,
      `Hardcoded service_role token leaked in ${file}`
    );
  }
});





