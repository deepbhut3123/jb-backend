import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectDatabase, getDatabaseStatus } from './config/database.js';
import { productImageDirectory } from './config/productImageStorage.js';
import authRoutes from './routes/authRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import userRoutes from './routes/userRoutes.js';
import leadRoutes from './routes/leadRoutes.js';
import productRoutes from './routes/productRoutes.js';
import quotationRoutes from './routes/quotationRoutes.js';
import leadOptionRoutes from './routes/leadOptionRoutes.js';
import categoryRoutes from './routes/categoryRoutes.js';
import whatsappRoutes from './routes/whatsappRoutes.js';
import followUpRoutes from './routes/followUpRoutes.js';
import pricingSettingsRoutes from './routes/pricingSettingsRoutes.js';
import smtpSettingsRoutes from './routes/smtpSettingsRoutes.js';
import bankSettingsRoutes from './routes/bankSettingsRoutes.js';
import searchRoutes from './routes/searchRoutes.js';
import profileRoutes from './routes/profileRoutes.js';
import roleRoutes from './routes/roleRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import salesOrderRoutes from './routes/salesOrderRoutes.js';
import { billingDocumentRoutes } from './routes/billingDocumentRoutes.js';
import { startWhatsAppService, stopWhatsAppService } from './services/whatsapp.js';
import { startFollowUpScheduler, stopFollowUpScheduler } from './services/followUps.js';

dotenv.config();

const app = express();
const port = process.env.PORT || 5000;
const currentFile = fileURLToPath(import.meta.url);
const currentDirectory = path.dirname(currentFile);
const normalizeOrigin = (origin) => origin.trim().replace(/\/+$/, '');
const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map(normalizeOrigin)
  .filter(Boolean);
const frontendVercelProject = process.env.FRONTEND_VERCEL_PROJECT || 'jb-frontend';
const frontendVercelScope = process.env.FRONTEND_VERCEL_SCOPE || 'deep-bhuts-projects';

function isFrontendVercelOrigin(origin) {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:'
      && url.hostname.endsWith('.vercel.app')
      && (url.hostname === `${frontendVercelProject}.vercel.app`
        || (url.hostname.startsWith(`${frontendVercelProject}-`)
          && url.hostname.endsWith(`-${frontendVercelScope}.vercel.app`)));
  } catch {
    return false;
  }
}

app.use(cors({
  origin(origin, callback) {
    const normalizedOrigin = origin ? normalizeOrigin(origin) : '';
    if (!origin || allowedOrigins.includes(normalizedOrigin) || isFrontendVercelOrigin(normalizedOrigin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`Origin ${origin} is not allowed by CORS.`));
  },
}));
app.use(express.json());
app.use('/public/products', express.static(productImageDirectory));
app.use('/public', express.static(path.join(currentDirectory, '..', 'public')));

app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/users', userRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/products', productRoutes);
app.use('/api/quotations', quotationRoutes);
app.use('/api/lead-options', leadOptionRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/followups', followUpRoutes);
app.use('/api/pricing-settings', pricingSettingsRoutes);
app.use('/api/smtp-settings', smtpSettingsRoutes);
app.use('/api/bank-settings', bankSettingsRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/sales-orders', salesOrderRoutes);
app.use('/api/invoices', billingDocumentRoutes('invoice'));
app.use('/api/proforma-invoices', billingDocumentRoutes('proforma'));

app.get('/api/health', (_request, response) => {
  response.json({
    status: 'ok',
    service: 'jb-backend',
    message: 'Backend is running.',
    database: getDatabaseStatus(),
  });
});

app.use((error, request, response, _next) => {
  console.error(error);
  if (error instanceof multer.MulterError) {
    return response.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({
      message: error.code === 'LIMIT_FILE_SIZE' ? 'Image must be 20 MB or smaller.' : 'Could not upload the image. Please check the selected file.',
    });
  }
  if (request.path.startsWith('/api/products') && ['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'ENOENT'].includes(error.code)) {
    return response.status(503).json({ message: 'Image storage is unavailable on the server. Please contact the administrator.' });
  }
  if (error.message === 'Only image files are allowed.' || error.message.startsWith('Invalid product image.') || error.message.startsWith('Could not process the product image.')) {
    return response.status(415).json({ message: error.message });
  }
  response.status(error.message === 'SMTP configuration is missing.' ? 503 : 500).json({
    message: error.message === 'SMTP configuration is missing.'
      ? 'Email service is not configured yet.'
      : 'Something went wrong on the server.',
  });
});

connectDatabase()
  .then(() => {
    const server = app.listen(port, process.env.HOST || undefined, () => {
      console.log(`API server listening on http://localhost:${port}`);
    });
    if (process.env.RUN_BACKGROUND_JOBS !== 'false') {
      startWhatsAppService().catch((error) => console.error('WhatsApp service startup failed:', error.message));
      startFollowUpScheduler().catch((error) => console.error('Follow-up scheduler startup failed:', error.message));
    }
    let stopping = false;
    async function shutdown() {
      if (stopping) return;
      stopping = true;
      const timeout = setTimeout(() => process.exit(1), 15000);
      timeout.unref();
      server.close();
      stopFollowUpScheduler();
      try { await stopWhatsAppService(); process.exit(0); }
      catch { process.exit(1); }
    }
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  })
  .catch((error) => {
    console.error('Failed to start server:', error.message);
    process.exit(1);
  });
