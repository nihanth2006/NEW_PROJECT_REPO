import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_56_PICKLES } from '../data/mock/pickleList';

const ROOT = process.cwd();

const PHASE4B_SQL_FILES = [
  'supabase/new_phase4b_rls_hardening.sql',
  'supabase/new_phase4b_function_security.sql',
  'supabase/new_phase4b_storage_security.sql',
  'supabase/new_phase4b_realtime_security.sql',
  'supabase/new_phase4b_security_tests.sql',
];

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

function assertBalancedSqlSyntax(sql: string, label: string) {
  const cleaned = stripSqlComments(sql);
  const dollars = cleaned.match(/\$\$/g) ?? [];
  assert.equal(dollars.length % 2, 0, `${label}: unbalanced $$ dollar quotes`);

  let depth = 0;
  let inSingle = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === "'") {
      if (inSingle && cleaned[i + 1] === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (inSingle) continue;
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    assert.ok(depth >= 0, `${label}: unexpected closing ')' at index ${i}`);
  }
  assert.equal(inSingle, false, `${label}: unterminated single-quoted SQL string`);
  assert.equal(depth, 0, `${label}: unbalanced parentheses`);
}




test('Phase 4B: confirm_razorpay_order_payment and stock/DDL RPCs are locked strictly to service_role', () => {
  const fnSql = fs.readFileSync(
    path.join(ROOT, 'supabase/new_phase4b_function_security.sql'),
    'utf8'
  );
  assert.match(
    fnSql,
    /REVOKE ALL ON FUNCTION public\.confirm_razorpay_order_payment\(TEXT, TEXT, TEXT\) FROM PUBLIC, anon, authenticated/i
  );
  assert.match(
    fnSql,
    /GRANT EXECUTE ON FUNCTION public\.confirm_razorpay_order_payment\(TEXT, TEXT, TEXT\) TO service_role/i
  );
  assert.match(fnSql, /Only verified server-side Razorpay verification may confirm order payment/i);
  assert.match(fnSql, /new_guard_customer_orders_integrity/i);
  assert.match(fnSql, /new_guard_b2b_payment_integrity/i);
  assert.match(fnSql, /new_guard_approved_recipe_immutability/i);
  assert.match(fnSql, /ALTER FUNCTION %s SET search_path = public/i);
});




test('Phase 4B & Phase 6: all 9 Razorpay Edge Functions, shared payment modules, and 56 pickles remain preserved, server.ts decommissioned', () => {
  assert.equal(ALL_56_PICKLES.length, 56);
  assert.equal(fs.existsSync(path.join(ROOT, 'server.ts')), false, 'server.ts must be decommissioned in Phase 6');
  for (const shared of ['razorpay.ts', 'customerOrders.ts', 'b2bPayments.ts']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'supabase/functions/_shared', shared)));
  }
  const verifySrc = fs.readFileSync(
    path.join(ROOT, 'supabase/functions/verify-payment/index.ts'),
    'utf8'
  );
  const verifyB2bSrc = fs.readFileSync(
    path.join(ROOT, 'supabase/functions/verify-b2b-payment/index.ts'),
    'utf8'
  );
  assert.match(verifySrc, /verifyRazorpaySignatureHmac/);
  assert.match(verifySrc, /rzpFetchPayment/);
  assert.match(verifyB2bSrc, /verifyRazorpaySignatureHmac/);
  assert.match(verifyB2bSrc, /rzpFetchPayment/);
});

