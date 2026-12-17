import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendDocumentPdfEmail } from './documentEmail.js';

test('document email requires a recipient and a PDF before connecting to SMTP', async () => {
  await assert.rejects(
    sendDocumentPdfEmail({ document: { email: '' }, pdf: Buffer.from('%PDF-'), label: 'Sales order', number: 'SO-1' }),
    (error) => error.status === 400 && /email address/.test(error.message),
  );
  await assert.rejects(
    sendDocumentPdfEmail({ document: { email: 'customer@example.com' }, pdf: Buffer.from('invalid'), label: 'Invoice', number: 'INV-1' }),
    (error) => error.status === 400 && /valid invoice PDF/.test(error.message),
  );
});
