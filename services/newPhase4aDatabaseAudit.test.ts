import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_56_PICKLES } from '../data/mock/pickleList';

const ROOT = process.cwd();

const PHASE4A_SQL_FILES = [
  'supabase/new_phase4a_database_inventory.sql',
  'supabase/new_phase4a_schema_integrity.sql',
  'supabase/new_phase4a_database_constraints.sql',
  'supabase/new_phase4a_database_indexes.sql',
  'supabase/new_phase4a_validation.sql',
];

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

function assertBalancedSqlSyntax(sql: string, fileLabel: string) {
  const cleaned = stripSqlComments(sql);

  // Dollar-quote tags ($$) must appear in balanced pairs
  const dollarMatches = cleaned.match(/\$\$/g) ?? [];
  assert.equal(
    dollarMatches.length % 2,
    0,
    `${fileLabel}: unbalanced $$ dollar-quote delimiters (${dollarMatches.length})`
  );

  // Parentheses must balance outside single-quoted strings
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
    assert.ok(depth >= 0, `${fileLabel}: unexpected closing ')' at index ${i}`);
  }
  assert.equal(inSingle, false, `${fileLabel}: unterminated single-quoted SQL string`);
  assert.equal(depth, 0, `${fileLabel}: unbalanced parentheses (final depth=${depth})`);
}









test('Phase 4A & Phase 6: Express server.ts is decommissioned, all 9 Razorpay Edge Functions, and all 56 pickles remain intact', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'server.ts')), false, 'server.ts must be decommissioned in Phase 6');
  assert.equal(ALL_56_PICKLES.length, 56, 'All 56 pickle products must remain intact');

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
    assert.ok(
      fs.existsSync(path.join(ROOT, 'supabase/functions', fn, 'index.ts')),
      `Razorpay Edge Function ${fn} must remain intact`
    );
  }
});
