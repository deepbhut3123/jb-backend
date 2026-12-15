import assert from 'node:assert/strict';
import { test } from 'node:test';
import SalesOrder from '../models/SalesOrder.js';
import { createSalesOrderForQuotation } from './salesOrders.js';

test('explicit quotation conversion creates its own order linked to the quotation', async (context) => {
  context.mock.method(SalesOrder, 'findOne', (filter) => {
    assert.deepEqual(filter, { quotationId: 'quotation-1' });
    return { lean: async () => null };
  });
  const create = context.mock.method(SalesOrder, 'create', async (payload) => ({ toObject: () => ({ _id: 'order-1', ...payload }) }));
  const result = await createSalesOrderForQuotation({
    _id: 'quotation-1', leadId: { _id: 'lead-1', company: 'Acme' }, company: 'Acme',
    items: [{ productName: 'Part', quantity: 2, unitPrice: 10, lineTotal: 20 }], subtotal: 20, amount: 20,
  }, 'user-1');
  assert.equal(result.created, true);
  assert.equal(result.order.quotationId, 'quotation-1');
  assert.equal(result.order.customerLeadId, 'lead-1');
  assert.equal(result.order.leadId, undefined);
  assert.equal(create.mock.callCount(), 1);
});

test('repeated conversion returns the order for that quotation', async (context) => {
  context.mock.method(SalesOrder, 'findOne', (filter) => {
    assert.deepEqual(filter, { quotationId: 'quotation-1' });
    return { lean: async () => ({ _id: 'order-1', quotationId: 'quotation-1' }) };
  });
  context.mock.method(SalesOrder, 'create', () => { throw new Error('Must not create a second order.'); });
  const result = await createSalesOrderForQuotation({ _id: 'quotation-1', leadId: 'lead-1' }, 'user-1');
  assert.equal(result.created, false);
  assert.equal(result.order._id, 'order-1');
});
