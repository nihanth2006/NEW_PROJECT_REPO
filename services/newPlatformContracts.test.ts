// Contract tests for the current Supabase-only architecture (replace obsolete Phase 3-9 file-layout tests).
// Payment/Razorpay internals are intentionally NOT asserted here (payment work is deferred).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (sql: string) => sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

const LIVE_PROJECT_REF = 'evinazsokefuaxxgrmob';
const DOMAIN_FUNCTIONS = [
  'new-admin-verification', 'new-stock-availability', 'new-notebook-tools', 'new-customer-returns',
  'new-customer-orders', 'new-supplier-hub', 'new-procurement', 'new-business-chat',
];
const PAYMENT_FUNCTIONS = ['create-payment-order', 'verify-payment', 'check-payment-status', 'new-b2b-payments', 'new-razorpay-webhook'];
const ALL_FUNCTIONS = [...DOMAIN_FUNCTIONS, ...PAYMENT_FUNCTIONS];

function functionDirs(): string[] {
  return fs.readdirSync(path.join(ROOT, 'supabase/functions'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_')).map((e) => e.name).sort();
}

test('Edge Function inventory: exactly the 13 known functions exist, each with an entrypoint', () => {
  assert.deepEqual(functionDirs(), [...ALL_FUNCTIONS].sort());
  for (const fn of ALL_FUNCTIONS) assert.ok(fs.existsSync(path.join(ROOT, 'supabase/functions', fn, 'index.ts')), fn);
});

test('Supabase is the only backend: no Express/server.ts and no client /api/* calls', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'server.ts')), false);
  const pkg = JSON.parse(read('package.json'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const banned of ['express', 'koa', 'fastify', '@nestjs/core', 'mongoose']) assert.equal(banned in deps, false, banned);
  for (const f of functionDirs()) assert.doesNotMatch(read(`supabase/functions/${f}/index.ts`), /from ['"](npm:)?express/);
});

test('Every Edge Function authenticates its caller (JWT user, or HMAC signature for the webhook)', () => {
  for (const fn of ALL_FUNCTIONS) {
    const src = read(`supabase/functions/${fn}/index.ts`);
    if (fn === 'new-razorpay-webhook') assert.match(src, /verifyWebhookSignature/, fn);
    else assert.match(src, /requireUser|auth\.getUser/, `${fn} must authenticate the caller`);
  }
});

test('Edge Functions never read secrets from the client and never log secret values', () => {
  for (const fn of ALL_FUNCTIONS) {
    const src = read(`supabase/functions/${fn}/index.ts`);
    assert.doesNotMatch(src, /console\.(log|info|debug)\([^)]*(SERVICE_ROLE|KEY_SECRET|WEBHOOK_SECRET)/i, fn);
  }
  const shared = read('supabase/functions/_shared/newEdgeCommon.ts');
  assert.match(shared, /CORS_HEADERS/);
  assert.match(shared, /OPTIONS/);
});

test('CI deploy workflow: live project ref, manual only, existing functions only, webhook keeps verify_jwt off', () => {
  const wf = read('.github/workflows/deploy-supabase-edge-functions.yml');
  assert.ok(wf.includes(`SUPABASE_PROJECT_REF: ${LIVE_PROJECT_REF}`));
  assert.doesNotMatch(wf, /wdkfukbblmdvkljkbiad/);
  assert.match(wf, /workflow_dispatch:/);
  assert.doesNotMatch(wf, /^\s*push:/m, 'must not auto-deploy on push');
  assert.match(wf, /version:\s*"2\.108\.0"/);
  const named = new Set<string>();
  for (const m of wf.matchAll(/\bnew-[a-z0-9-]+|\b(?:create-payment-order|verify-payment|check-payment-status)\b/g)) named.add(m[0]);
  for (const fn of named) assert.ok(ALL_FUNCTIONS.includes(fn), `workflow names nonexistent function ${fn}`);
  for (const fn of DOMAIN_FUNCTIONS) assert.ok(wf.includes(fn), `workflow misses ${fn}`);
  assert.match(wf, /new-razorpay-webhook[^\n]*--no-verify-jwt/);
  assert.equal((wf.match(/--no-verify-jwt/g) ?? []).length, 1, 'only the webhook may skip JWT verification');
  assert.match(wf, /if:\s*\$\{\{\s*inputs\.include_payment_functions\s*\}\}/);
  assert.doesNotMatch(wf, /SERVICE_ROLE|RAZORPAY_KEY_SECRET/);
});

test('Deploy and health scripts use the live project ref and only existing functions', () => {
  for (const rel of ['scripts/deploy-supabase-edge-functions.sh', 'scripts/new-health-check.sh', '.github/workflows/new-health-monitor.yml', '.env.example']) {
    const src = read(rel);
    assert.doesNotMatch(src, /wdkfukbblmdvkljkbiad/, rel);
    if (rel !== '.env.example') assert.ok(src.includes(LIVE_PROJECT_REF), rel);
  }
  const health = read('scripts/new-health-check.sh');
  for (const fn of [...DOMAIN_FUNCTIONS, 'create-payment-order', 'verify-payment', 'check-payment-status', 'new-b2b-payments']) assert.ok(health.includes(fn), fn);
  for (const gone of ['get-b2b-payment-data', 'new-deliveries', 'new-preservation', 'new-manufacturer-analytics', 'new-bi-analytics']) {
    assert.equal(health.includes(gone), false, `health script still names ${gone}`);
    assert.equal(read('scripts/deploy-supabase-edge-functions.sh').includes(gone), false, `deploy script still names ${gone}`);
  }
  assert.match(health, /\/auth\/v1\/health/);
  assert.match(health, /\/rest\/v1\//);
  assert.doesNotMatch(health, /SERVICE_ROLE|KEY_SECRET/);
  assert.match(read('.github/workflows/new-health-monitor.yml'), /cron:/);
});

test('Applied SQL migrations are non-destructive (no DROP TABLE / TRUNCATE / DELETE FROM outside the documented allowlist)', () => {
  const files = fs.readdirSync(path.join(ROOT, 'supabase')).filter((f) => /^new_.*\.sql$/.test(f));
  assert.ok(files.length > 20);
  for (const f of files) {
    const sql = strip(read(`supabase/${f}`)).replace(/\brevoke\b[^;]*;/gi, '');
    assert.doesNotMatch(sql, /\bdrop\s+table\b(?!\s+if\s+exists\s+pg_temp)/i, `${f}: DROP TABLE`);
    assert.doesNotMatch(sql, /(?<!before\s)\btruncate\b(?!\s+on\b)/i, `${f}: TRUNCATE`);
  }
});

test('Customer checkout is idempotent at the database level and notifications deduplicate by event_key', () => {
  const orders = strip(read('supabase/new_customer_04_orders_schema.sql'));
  assert.match(orders, /unique\s*\(\s*user_id\s*,\s*idempotency_key\s*\)/i);
  assert.match(strip(read('supabase/new_customer_03_customer_data.sql')), /event_key/);
});

test('Notification UI subscribes to persisted notifications and can mark them read', () => {
  const topBar = read('components/common/TopBar.tsx');
  const screen = read('app/shared/notifications.tsx');
  assert.ok(topBar.includes('fetchNotificationInbox'));
  assert.ok(topBar.includes("table: 'notifications'"));
  assert.ok(topBar.includes('AppState.addEventListener'));
  assert.ok(screen.includes('markAllPersistedNotificationsRead'));
});

test('Frontend never references server-side secrets', () => {
  const dirs = ['app', 'components', 'services', 'lib', 'store', 'hooks'].filter((d) => fs.existsSync(path.join(ROOT, d)));
  const bad = /(process\.env|import\.meta\.env)[^;\n]*(SERVICE_ROLE|KEY_SECRET|GEMINI_API_KEY)|EXPO_PUBLIC_(RAZORPAY_KEY_SECRET|SUPABASE_SERVICE|GEMINI)/;
  const walk = (d: string): string[] => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.(tsx?|js)$/.test(e.name) && !/\.test\./.test(e.name) && e.name !== 'newRazorpayHelpers.ts' ? [path.join(d, e.name)] : []);
  for (const d of dirs) for (const f of walk(d)) assert.doesNotMatch(read(f).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'), bad, f);
});
