import multer from 'multer';
import nodemailer from 'nodemailer';
import { getEffectiveSmtpSettings } from './smtpSettings.js';

export const documentPdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } }).single('pdf');

export async function sendDocumentPdfEmail({ document, pdf, label, number }) {
  const recipient = String(document.email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    const error = new Error(`Add a valid email address to the ${label.toLowerCase()} before sending.`);
    error.status = 400;
    throw error;
  }
  if (!pdf || pdf.subarray(0, 5).toString() !== '%PDF-') {
    const error = new Error(`A valid ${label.toLowerCase()} PDF is required.`);
    error.status = 400;
    throw error;
  }
  const settings = await getEffectiveSmtpSettings();
  const transporter = nodemailer.createTransport({ host: settings.host, port: settings.port, secure: settings.secure, auth: { user: settings.username, pass: settings.password } });
  await transporter.sendMail({
    from: settings.from,
    to: recipient,
    subject: `${label} ${number} from JB Corporation`,
    text: `Dear ${document.contactName || 'Customer'},\n\nPlease find attached ${label.toLowerCase()} ${number} for ${document.company || 'your company'}.\n\nRegards,\nJB Corporation`,
    attachments: [{ filename: `${number.replace(/[^a-z0-9-]/gi, '-')}.pdf`, content: pdf, contentType: 'application/pdf' }],
  });
  return recipient;
}
