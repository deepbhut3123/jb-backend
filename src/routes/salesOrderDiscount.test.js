import assert from 'node:assert/strict';
import { test } from 'node:test';
import Lead from '../models/Lead.js';
import SalesOrder from '../models/SalesOrder.js';
import salesOrderRoutes from './salesOrderRoutes.js';

test('manual sales order saves item discount before calculating GST', async (context) => {
  const userId = '507f1f77bcf86cd799439013';
  const leadId = '507f1f77bcf86cd799439012';
  const orderId = '507f1f77bcf86cd799439011';
  context.mock.method(Lead, 'findById', () => ({ lean: async () => ({ _id: leadId, createdBy: userId }) }));
  const create = context.mock.method(SalesOrder, 'create', async (data) => ({ _id: orderId, ...data }));
  context.mock.method(SalesOrder, 'findById', () => ({ populate() { return this; }, lean: async () => ({ ...create.mock.calls[0].arguments[0], _id: orderId, createdAt: new Date('2026-12-15') }) }));
  const route = salesOrderRoutes.stack.find((layer) => layer.route?.path === '/' && layer.route.methods.post).route.stack.at(-1).handle;
  const response = { code: 200, body: null, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await route({ user: { _id: userId, role: 2 }, permissions: [], body: {
    customerLeadId: leadId, company: 'Acme', items: [{ productName: 'Part', quantity: 2, unitPrice: 100, taxRate: 5, discountPercent: 10 }],
  } }, response, (error) => { throw error; });
  assert.equal(response.code, 201);
  assert.equal(response.body.order.items[0].discountAmount, 20);
  assert.equal(response.body.order.items[0].lineTotal, 180);
  assert.equal(response.body.order.taxAmount, 9);
  assert.equal(response.body.order.amount, 189);
});
