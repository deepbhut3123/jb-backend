import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentTotals } from './documentTotals.js';

test('document totals include editable item GST and 18% freight GST', () => {
  const items = [
    { lineTotal: 100, taxRate: 5 },
    { lineTotal: 200, taxRate: 18 },
    { lineTotal: 50, taxRate: 0 },
  ];
  assert.deepEqual(documentTotals(items, 10), { subtotal: 350, taxAmount: 42.8, amount: 402.8 });
});

test('quotation conversions apply item GST after the quotation discount', () => {
  assert.deepEqual(documentTotals([{ lineTotal: 100, taxRate: 18 }], 0, 90), { subtotal: 100, taxAmount: 16.2, amount: 106.2 });
});
