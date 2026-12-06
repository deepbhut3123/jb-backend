import assert from 'node:assert/strict';
import test from 'node:test';
import { followUpDueAt, followUpMessage, followUpRecipient } from './followUps.js';

test('follow-up timing uses the sent date and configured India time', () => {
  assert.equal(followUpDueAt('2026-11-30T18:45:00.000Z', 3, '10:15').toISOString(), '2026-12-04T04:45:00.000Z');
});

test('quotation phone numbers become WhatsApp chat recipients', () => {
  assert.equal(followUpRecipient('98765 43210'), '919876543210@c.us');
  assert.equal(followUpRecipient('+91 98765 43210'), '919876543210@c.us');
  assert.equal(followUpRecipient('not a number'), '');
});

test('follow-up message fills quotation details', () => {
  const quotation = { company: 'Acme', contactName: 'Anita', quotationDate: '2026-11-30', quotationYear: 2026, serialNumber: 23, creatorInitial: 'J' };
  assert.equal(followUpMessage('Hello {contact}, {quotationNumber} for {company}', quotation), 'Hello Anita, JB/QTN/2026/23/J for Acme');
});
