// Stage 3 contracts: supplier and manufacturer business chat and purchase orders use live records only.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const root = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

function activeSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name);
    const full = join(root, rel);
    if (statSync(full).isDirectory()) {
      activeSources(rel, out);
    } else if (['.ts', '.tsx'].includes(extname(name)) && !/\.test\.tsx?$/.test(name)) {
      out.push(rel);
    }
  }
  return out;
}

describe('manufacturer open request chat opens the real conversation', () => {
  const src = read('app/manufacturer/newOpenRequestDetails.tsx');
  it('does not route to the demo chat or a demo conversation id', () => {
    assert.equal(src.includes("'/shared/chat'"), false);
    assert.equal(src.includes("'conv-1'"), false);
  });
  it('opens the conversation created on acceptance', () => {
    assert.ok(src.includes('conversation_id'));
    assert.ok(src.includes('/manufacturer/newManufacturerChatConversation'));
  });
});

describe('legacy shared chat screens are retired redirects', () => {
  for (const file of ['app/shared/chat.tsx', 'app/shared/conversations.tsx']) {
    it(`${file} has no demo content and redirects to the real inbox`, () => {
      const src = read(file);
      for (const token of ['PO-2026', 'Raw Mango', 'GreenHarvest', 'Sri Lakshmi', 'INITIAL_', 'useAppStore((s) => s.conversations)', 'chatMessages']) {
        assert.equal(src.includes(token), false, `found ${token}`);
      }
      assert.ok(src.includes('router.replace'));
      assert.ok(src.includes('newSupplierChatInbox'));
      assert.ok(src.includes('newManufacturerChatInbox'));
    });
  }
});

describe('no demo purchase orders or demo business names in active code', () => {
  const files = activeSources('app').concat(activeSources('services'), activeSources('components'));
  it('no hard-coded demo purchase order id', () => {
    for (const f of files) assert.equal(read(f).includes('PO-2026-0084'), false, f);
  });
  it('manufacturer screens do not fall back to a demo business name', () => {
    for (const f of files.filter((p) => p.startsWith('app/manufacturer'))) {
      assert.equal(/companyName \|\| 'Sri Lakshmi/.test(read(f)), false, f);
    }
  });
});

describe('supplier orders read live purchase orders', () => {
  it('supplier order list is backed by newSupplierOpsService (new_purchase_orders)', () => {
    assert.ok(read('app/supplier/(tabs)/orders.tsx').includes('newSupplierOpsService'));
    assert.ok(read('services/newSupplierOpsService.ts').includes("from('new_purchase_orders')"));
  });
  it('supplier order list does not read the mock supplier orders seed', () => {
    assert.equal(read('app/supplier/(tabs)/orders.tsx').includes('INITIAL_SUPPLIER_ORDERS'), false);
  });
});
