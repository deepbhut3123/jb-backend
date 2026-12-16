import assert from 'node:assert/strict';
import { test } from 'node:test';
import BillingDocument from '../models/BillingDocument.js';
import Lead from '../models/Lead.js';
import { billingDocumentRoutes } from './billingDocumentRoutes.js';

const documentId = '507f1f77bcf86cd799439011';
const customerId = '507f1f77bcf86cd799439012';
const userId = '507f1f77bcf86cd799439013';

function handler(kind, path, method) {
  const route = billingDocumentRoutes(kind).stack.find((layer) => layer.route?.path === path && layer.route.methods[method]).route;
  return route.stack.at(-1).handle;
}

function responseRecorder() {
  return { code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}

test('invoice creation applies the item discount before GST', async (context) => {
  context.mock.method(Lead, 'findById', () => ({ lean: async () => ({ _id: customerId, createdBy: userId, company: 'Acme' }) }));
  const create = context.mock.method(BillingDocument, 'create', async (data) => ({ toObject: () => ({ ...data, _id: documentId, createdAt: new Date('2026-12-15') }) }));
  const response = responseRecorder();
  await handler('invoice', '/', 'post')({ user: { _id: userId, role: 2 }, permissions: ['invoices.create'], body: {
    customerLeadId: customerId, company: 'Acme', orderDate: '2026-12-15', freightPacking: 5,
    items: [{ productName: 'Part', quantity: 2, unitPrice: 10, taxRate: 18, discountPercent: 10 }],
  } }, response, (error) => { throw error; });
  assert.equal(response.code, 201);
  assert.equal(create.mock.calls[0].arguments[0].kind, 'invoice');
  assert.equal(response.body.order.orderNumber, 'INV-2026-439011');
  assert.equal(response.body.order.items[0].lineSubtotal, 20);
  assert.equal(response.body.order.items[0].discountAmount, 2);
  assert.equal(response.body.order.items[0].lineTotal, 18);
  assert.equal(response.body.order.subtotal, 18);
  assert.equal(response.body.order.taxAmount, 4.14);
  assert.equal(response.body.order.amount, 27.14);
});

test('invoice and proforma lists use separate scopes and numbers', async (context) => {
  for (const [kind, prefix] of [['invoice', 'INV'], ['proforma', 'PI']]) {
    const count = context.mock.method(BillingDocument, 'countDocuments', async (filter) => {
      assert.equal(filter.kind, kind);
      return 1;
    });
    const find = context.mock.method(BillingDocument, 'find', (filter) => {
      assert.deepEqual(filter, { kind, createdBy: userId });
      const query = { populate() { return this; }, sort() { return this; }, skip() { return this; }, limit() { return this; }, lean: async () => [{ _id: documentId, createdAt: new Date('2026-12-15'), kind, createdBy: userId }] };
      return query;
    });
    const response = responseRecorder();
    await handler(kind, '/', 'get')({ user: { _id: userId, role: 2 }, permissions: [], query: {} }, response, (error) => { throw error; });
    assert.equal(response.code, 200);
    assert.equal(response.body.orders[0].orderNumber, `${prefix}-2026-439011`);
    assert.equal(count.mock.callCount(), 1);
    assert.equal(find.mock.callCount(), 1);
    count.mock.restore();
    find.mock.restore();
  }
});
