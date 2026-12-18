#!/usr/bin/env node
// Copies the pure order rules/mapper used by the app into supabase/functions/_shared so the Edge Functions
// run the exact same logic. Deno requires explicit `.ts` import extensions, so relative imports are rewritten.
// Usage: node supabase/scripts/new_sync_edge_shared.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const files = ['newCustomerOrderRules.ts', 'newCustomerOrderMapper.ts'];

for (const file of files) {
  const src = readFileSync(join(root, 'services', file), 'utf8');
  const out = src.replace(/from '(\.\/[A-Za-z0-9_]+)'/g, "from '$1.ts'");
  const banner = `// AUTO-GENERATED from services/${file} by supabase/scripts/new_sync_edge_shared.mjs — do not edit here.\n`;
  writeFileSync(join(root, 'supabase', 'functions', '_shared', file), banner + out);
  console.log(`synced ${file}`);
}
