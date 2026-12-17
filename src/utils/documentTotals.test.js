import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentTotals, normalizeGeneralDiscount, savedGeneralDiscount } from './documentTotals.js';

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

test('item and general discounts remain separate and GST follows both discounts', () => {
  const items = [{ lineTotal: 180, taxRate: 18 }, { lineTotal: 50, taxRate: 5 }];
  const discount = normalizeGeneralDiscount({ generalDiscountPercent: 10 }, 230);
  assert.deepEqual(discount, { generalDiscountAmount: 23, generalDiscountPercent: 10, invalidGeneralDiscount: false });
  assert.deepEqual(documentTotals(items, 10, 217), { subtotal: 230, taxAmount: 33.21, amount: 250.21 });
  assert.deepEqual(normalizeGeneralDiscount({ generalDiscountMode: 'amount', generalDiscountAmount: 23 }, 230), discount);
  assert.equal(normalizeGeneralDiscount({ generalDiscountMode: 'amount', generalDiscountAmount: 231 }, 230).invalidGeneralDiscount, true);
});

test('older converted documents recover their general discount from saved totals', () => {
  assert.equal(savedGeneralDiscount({ items: [{ lineTotal: 180 }], freightPacking: 10, taxAmount: 32.4, amount: 172.4 }), 50);
  assert.equal(savedGeneralDiscount({ items: [{ lineTotal: 180 }], generalDiscountAmount: 18, taxAmount: 32.4, amount: 172.4 }), 18);
});
