import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { newReportRange, newRowsToCsv, newSummaryToCsv, newToCsv } from './newReportExport';

describe('newReportRange', () => {
  const today = new Date(Date.UTC(2026, 2, 5));
  test('daily is today only', () => assert.deepEqual(newReportRange('daily', today), { from: '2026-03-05', to: '2026-03-05' }));
  test('weekly is 7 inclusive days', () => assert.deepEqual(newReportRange('weekly', today), { from: '2026-02-27', to: '2026-03-05' }));
  test('monthly is 30 inclusive days', () => assert.deepEqual(newReportRange('monthly', today), { from: '2026-02-04', to: '2026-03-05' }));
});

describe('newToCsv', () => {
  test('BOM, CRLF and quoting', () => {
    const c = newToCsv(['a', 'b'], [['x,y', 'say "hi"']]);
    assert.equal(c.startsWith('\uFEFF'), true);
    assert.ok(String(c).includes('a,b\r\n'));
    assert.ok(String(c).includes('"x,y","say ""hi"""'));
  });
  test('null is blank, zero stays 0', () => {
    assert.equal(newToCsv(['n'], [[null], [0], [undefined]]), '\uFEFFn\r\n\r\n0\r\n\r\n');
  });
  test('formula injection is neutralised but numbers are kept', () => {
    const c = newToCsv(['v'], [['=SUM(A1)'], ['-5'], ['+cmd']]);
    assert.ok(String(c).includes("'=SUM(A1)"));
    assert.ok(String(c).includes('\r\n-5\r\n'));
    assert.ok(String(c).includes("'+cmd"));
  });
});

describe('section exports', () => {
  test('rows union of keys', () => {
    const c = newRowsToCsv([{ a: 1 }, { a: 2, b: null }]);
    assert.equal(c, '\uFEFFa,b\r\n1,\r\n2,\r\n');
  });
  test('summary flattens nested objects, skips arrays, keeps null blank', () => {
    const c = newSummaryToCsv({ orders: { total: 3, rate: null }, list: [1] });
    assert.equal(c, '\uFEFFmetric,value\r\norders.total,3\r\norders.rate,\r\n');
  });
});
