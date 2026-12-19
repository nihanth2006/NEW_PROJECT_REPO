import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const fnDir = join(root, 'supabase', 'functions');
const read = (p: string) => readFileSync(p, 'utf8');
const functions = readdirSync(fnDir).filter((d) => !d.startsWith('_') && statSync(join(fnDir, d)).isDirectory());

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (['node_modules', '.git', 'dist'].includes(e)) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}

// Functions that are invoked by the frontend but have no source yet (known gaps, reported as NOT IMPLEMENTED).
const KNOWN_UNBUILT = new Set(['new-business-chat', 'new-deliveries', 'new-preservation', 'new-bi-analytics', 'new-manufacturer-analytics']);

test('every function the frontend invokes exists in supabase/functions or is a declared known gap', () => {
  const invoked = new Set<string>();
  for (const f of walk(join(root, 'services'))) {
    if (f.endsWith('.test.ts')) continue;
    for (const m of read(f).matchAll(/['"`]((?:new-[a-z0-9-]+)|create-payment-order|verify-payment|check-payment-status)['"`]/g)) {
      if (/invoke|Edge|FUNCTION/i.test(read(f))) invoked.add(m[1]);
    }
  }
  for (const name of invoked) {
    if (!/^new-[a-z-]+$|^(create-payment-order|verify-payment|check-payment-status)$/.test(name)) continue;
    if (name.startsWith('new-') && !functions.includes(name) && !KNOWN_UNBUILT.has(name)) {
      // names like table/bucket identifiers also start with new-; only flag names that look like function slugs used with invoke
      const usedAsFn = walk(join(root, 'services')).some((f) => !f.endsWith('.test.ts') && new RegExp(`(invoke|callEdge|invokeNewEdge)[^\\n]{0,80}['"\`]${name}['"\`]`).test(read(f)));
      assert.equal(usedAsFn, false, `frontend invokes ${name} which has no source and is not a declared gap`);
    }
  }
});

test('every function authenticates the caller or verifies a signature (webhook)', () => {
  for (const fn of functions) {
    const src = read(join(fnDir, fn, 'index.ts'));
    if (fn === 'new-razorpay-webhook') {
      assert.match(src, /x-razorpay-signature/i, `${fn} must verify the Razorpay signature`);
      assert.match(src, /RAZORPAY_WEBHOOK_SECRET/);
      continue;
    }
    assert.ok(/requireUser\(|authenticateRequestUser\(|requireSuperAdmin\(|auth\.getUser\(/.test(src), `${fn} must verify the caller JWT`);
  }
});

test('no Express / standalone Node backend / other backend SDKs anywhere in functions', () => {
  for (const f of walk(fnDir)) {
    const src = read(f);
    assert.doesNotMatch(src, /from ['"](express|fastify|koa|firebase|firebase-admin|axios|pg|mysql2?|mongoose)['"]/, f);
    assert.doesNotMatch(src, /app\.listen\(|createServer\(/, f);
  }
});

test('service-role key and Razorpay secrets never appear in frontend code', () => {
  const offenders: string[] = [];
  for (const dir of ['services', 'components', 'screens', 'app', 'src', 'lib', 'hooks']) {
    const d = join(root, dir);
    if (!existsSync(d)) continue;
    for (const f of walk(d)) {
      if (f.endsWith('.test.ts') || f.endsWith('.test.tsx')) continue;
      const src = read(f);
      if (/SERVICE_ROLE|service_role_key|VITE_RAZORPAY_KEY_SECRET|EXPO_PUBLIC_RAZORPAY_KEY_SECRET|RAZORPAY_WEBHOOK_SECRET/.test(src.replace(/\/\/.*$/gm, ''))) offenders.push(f);
    }
  }
  assert.deepEqual(offenders, []);
});

test('payments become PAID only through verified provider evidence', () => {
  const verify = read(join(fnDir, 'verify-payment', 'index.ts'));
  assert.match(verify, /applyProviderPayment|verifyCheckoutSignature/);
  const b2b = read(join(fnDir, 'new-b2b-payments', 'index.ts'));
  assert.match(b2b, /verifyCheckoutSignature/);
  assert.match(b2b, /payment\.status !== 'captured'/);
  assert.match(b2b, /Number\(payment\?\.amount\) !== Number\(row\.amount_paise\)/);
  const hook = read(join(fnDir, 'new-razorpay-webhook', 'index.ts'));
  assert.match(hook, /captured/);
  for (const fn of functions) {
    const src = read(join(fnDir, fn, 'index.ts'));
    assert.doesNotMatch(src, /payment_status:\s*['"]PAID['"]/, `${fn} must not write PAID directly`);
    assert.doesNotMatch(src, /\.update\(\s*\{[^}]*status:\s*['"]PAID['"]/, `${fn} must not update status to PAID directly`);
  }
});

test('procurement: decision is read from body.decision (router field body.action is never the decision)', () => {
  const src = read(join(fnDir, 'new-procurement', 'index.ts'));
  assert.match(src, /String\(body\.decision \?\? ''\)/);
  assert.doesNotMatch(src, /body\.action \?\? body\.decision/);
  assert.match(read(join(fnDir, 'new-procurement', 'newProcurementRules.ts')), /'supplier_inbox'/);
});

test('supplier hub never calls the nonexistent godown RPC', () => {
  assert.doesNotMatch(read(join(fnDir, 'new-supplier-hub', 'index.ts')), /new_update_godown_and_sync_ingredients/);
});
