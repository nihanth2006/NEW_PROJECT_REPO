import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

const EXPECTED_EDGE_FUNCTIONS = [
  // Existing webhookless Razorpay payment Edge Functions (9)
  'create-payment-order',
  'verify-payment',
  'check-payment-status',
  'get-b2b-payment-data',
  'create-b2b-payment-request',
  'get-b2b-checkout-config',
  'verify-b2b-payment',
  'cancel-b2b-payment-request',
  'mark-b2b-payment-failed',
  // New project-wide Supabase-only domain Edge Functions (11)
  'new-admin-verification',
  'new-stock-availability',
  'new-notebook-tools',
  'new-customer-returns',
  'new-customer-orders',
  'new-deliveries',
  'new-preservation',
  'new-manufacturer-analytics',
  'new-business-chat',
  'new-supplier-hub',
  'new-procurement',
];

function walkCodeFiles(dirRel: string): string[] {
  const full = path.join(ROOT, dirRel);
  if (!fs.existsSync(full)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const childRel = path.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkCodeFiles(childRel));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
      results.push(childRel);
    }
  }
  return results;
}

test('Express server.ts is completely removed', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'server.ts')), false, 'server.ts must not exist');
});

test('package.json has zero Express or custom Node backend dependencies/scripts', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const allDeps = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
  };

  for (const forbidden of ['express', '@types/express', 'http-proxy-middleware', '@google/genai']) {
    assert.equal(
      forbidden in allDeps,
      false,
      `Forbidden backend dependency "${forbidden}" must be removed from package.json`
    );
  }

  for (const [scriptName, scriptCmd] of Object.entries(pkg.scripts ?? {})) {
    assert.equal(
      String(scriptCmd).includes('server.ts'),
      false,
      `package.json script "${scriptName}" must not reference server.ts`
    );
  }
});

test('app.json and .env.example have no Express API URL configuration', () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  assert.equal(
    Boolean(appJson?.expo?.extra?.apiBaseUrl !== undefined),
    false,
    'app.json must not declare expo.extra.apiBaseUrl'
  );

  const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.equal(envExample.includes('EXPO_PUBLIC_SUPABASE_URL'), true);
  assert.equal(envExample.includes('EXPO_PUBLIC_SUPABASE_ANON_KEY'), true);
  assert.equal(envExample.includes('EXPO_PUBLIC_API_BASE_URL'), false);
  assert.equal(envExample.includes('EXPO_PUBLIC_API_URL'), false);
});

test('Frontend codebase has zero active Express /api/* calls or secret leaks', () => {
  const dirs = ['app', 'components', 'data', 'services', 'lib', 'store'];
  const files = dirs.flatMap(walkCodeFiles);
  assert.ok(files.length > 50, 'Expected substantial frontend codebase');

  const apiCallPattern = /['"`](\/api\/|https?:\/\/[^'"`]+\/api\/)/;
  const legacyEnvPattern = /\bEXPO_PUBLIC_API_(BASE_)?URL\b/;
  const secretLeakPattern =
    /(?:process\.env|import\.meta\.env)\s*(?:\.\s*|\[\s*['"`])(SUPABASE_SERVICE_ROLE_KEY|RAZORPAY_KEY_SECRET|GEMINI_API_KEY)\b/;

  for (const relPath of files) {
    const content = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    // Strip single-line comments to ignore historical deprecation notes
    const codeOnly = content
      .split('\n')
      .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*'))
      .join('\n');

    assert.equal(
      apiCallPattern.test(codeOnly),
      false,
      `Found legacy Express /api/* reference in ${relPath}`
    );
    assert.equal(
      legacyEnvPattern.test(codeOnly),
      false,
      `Found legacy EXPO_PUBLIC_API_* reference in ${relPath}`
    );

    if (relPath === 'services/newRazorpayHelpers.ts') {
      continue;
    }

    assert.equal(
      codeOnly.includes('newRazorpayHelpers'),
      false,
      `Frontend runtime file ${relPath} must not import Node-only newRazorpayHelpers`
    );

    assert.equal(
      secretLeakPattern.test(codeOnly),
      false,
      `Found forbidden server-side secret reference in frontend file ${relPath}`
    );
  }
});





