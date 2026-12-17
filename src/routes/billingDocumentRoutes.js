import { Router } from 'express';
import mongoose from 'mongoose';
import { documentTotals, normalizeGeneralDiscount, savedGeneralDiscount } from '../utils/documentTotals.js';
import BillingDocument from '../models/BillingDocument.js';
import Lead from '../models/Lead.js';
import Quotation from '../models/Quotation.js';
import { requireAuth, requireAnyPermission, requirePermission } from '../middleware/auth.js';
import { documentPdfUpload, sendDocumentPdfEmail } from '../services/documentEmail.js';

const statuses = ['Pending', 'Processing', 'Completed', 'Cancelled'];
const isAdmin = (user) => [1, 3].includes(Number(user.role));
const isDateOnly = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
const names = {
  invoice: { label: 'Invoice', prefix: 'INV', permission: 'invoices' },
  proforma: { label: 'Proforma invoice', prefix: 'PI', permission: 'proformaInvoices' },
};

function normalize(body = {}) {
  const rawItems = Array.isArray(body.items) ? body.items : [];
  const items = rawItems.slice(0, 100).map((item) => {
    const productName = String(item.productName || '').trim();
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);
    const taxRate = Number(item.taxRate ?? 18);
    const discountPercent = Number(item.discountPercent ?? 0);
    if (!productName || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100 || !Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) return null;
    const lineSubtotal = Number((quantity * unitPrice).toFixed(2));
    const discountAmount = Number((lineSubtotal * discountPercent / 100).toFixed(2));
    return {
      productId: mongoose.Types.ObjectId.isValid(item.productId) ? item.productId : null,
      productName,
      productCode: String(item.productCode || '').trim(),
      description: String(item.description || productName).trim(),
      unit: String(item.unit || '').trim(),
      quantity, unitPrice, taxRate, lineSubtotal, discountPercent, discountAmount, lineTotal: Number((lineSubtotal - discountAmount).toFixed(2)),
    };
  }).filter(Boolean);
  const freightPacking = Number(body.freightPacking ?? 0);
  const productsAmount = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const generalDiscount = normalizeGeneralDiscount(body, productsAmount);
  const totals = documentTotals(items, freightPacking, productsAmount - generalDiscount.generalDiscountAmount + freightPacking);
  return {
    customerLeadId: String(body.customerLeadId || '').trim() || null,
    contactPersonId: String(body.contactPersonId || '').trim() || null,
    company: String(body.company || '').trim(),
    contactName: String(body.contactName || '').trim(),
    email: String(body.email || '').trim().toLowerCase(),
    phone: String(body.phone || '').trim(),
    address: String(body.address || '').trim(),
    items,
    invalidItems: rawItems.length !== items.length || rawItems.length > 100,
    ...totals, ...generalDiscount, freightPacking,
    orderDate: body.orderDate ? new Date(body.orderDate) : new Date(),
    status: String(body.status || 'Pending'),
    notes: String(body.notes || '').trim(),
  };
}

function validate(document) {
  if (!document.company || document.company.length > 120) return 'Enter a valid company name.';
  if (document.invalidItems || !document.items.length) return 'Add at least one valid product.';
  if (document.invalidGeneralDiscount) return 'Enter a valid general discount within the products total.';
  if (!Number.isFinite(document.freightPacking) || document.freightPacking < 0) return 'Enter a valid freight / packing amount.';
  if (Number.isNaN(document.orderDate.getTime())) return 'Enter a valid date.';
  if (!statuses.includes(document.status)) return 'Choose a valid status.';
  if (document.notes.length > 3000) return 'Notes cannot exceed 3,000 characters.';
  return null;
}

async function validateCustomer(document, request, permission) {
  if (!document.customerLeadId) return document.contactPersonId ? 'Select a company before selecting a person.' : null;
  if (!mongoose.Types.ObjectId.isValid(document.customerLeadId)) return 'Select a valid company.';
  const lead = await Lead.findById(document.customerLeadId).lean();
  if (!lead) return 'The selected company no longer exists.';
  const access = isAdmin(request.user) || request.permissions?.includes(`${permission}.viewAll`) || request.permissions?.includes('leads.viewAll') || String(lead.createdBy) === String(request.user._id) || String(lead.assignedTo) === String(request.user._id);
  if (!access) return 'You do not have access to this company.';
  if (document.contactPersonId && (!mongoose.Types.ObjectId.isValid(document.contactPersonId) || !lead.companyPersons?.some((person) => String(person._id) === document.contactPersonId))) return 'The selected person does not belong to this company.';
  return null;
}

function serialize(document, prefix) {
  return {
    ...document,
    _id: String(document._id),
    customerLeadId: document.customerLeadId ? String(document.customerLeadId) : null,
    contactPersonId: document.contactPersonId ? String(document.contactPersonId) : null,
    createdBy: document.createdBy?._id ? String(document.createdBy._id) : String(document.createdBy || ''),
    createdByName: document.createdBy?.name || '',
    orderNumber: `${prefix}-${new Date(document.createdAt || document.orderDate || Date.now()).getFullYear()}-${String(document._id).slice(-6).toUpperCase()}`,
  };
}

export function billingDocumentRoutes(kind) {
  const config = names[kind];
  if (!config) throw new Error('Unknown billing document type.');
  const router = Router();
  const scope = (request) => isAdmin(request.user) || request.permissions?.includes(`${config.permission}.viewAll`) ? { kind } : { kind, createdBy: request.user._id };
  router.use(requireAuth);

  router.get('/', requirePermission(`${config.permission}.view`), async (request, response, next) => {
    try {
      const filter = scope(request);
      if (statuses.includes(request.query.status)) filter.status = request.query.status;
      const { dateFrom, dateTo } = request.query;
      if ([dateFrom, dateTo].some((value) => value && !isDateOnly(value)) || (dateFrom && dateTo && dateFrom > dateTo)) return response.status(400).json({ message: 'Enter a valid date range.' });
      if (dateFrom || dateTo) {
        filter.orderDate = {};
        if (dateFrom) filter.orderDate.$gte = new Date(`${dateFrom}T00:00:00.000Z`);
        if (dateTo) filter.orderDate.$lt = new Date(Date.parse(`${dateTo}T00:00:00.000Z`) + 86400000);
      }
      if (request.query.search?.trim()) {
        const search = request.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [{ company: { $regex: search, $options: 'i' } }, { contactName: { $regex: search, $options: 'i' } }, { 'items.productName': { $regex: search, $options: 'i' } }];
      }
      const page = Math.max(Number.parseInt(request.query.page, 10) || 1, 1);
      const limit = Math.min(Math.max(Number.parseInt(request.query.limit, 10) || 20, 1), 100);
      const [total, documents] = await Promise.all([
        BillingDocument.countDocuments(filter),
        BillingDocument.find(filter).populate('createdBy', 'name').sort({ orderDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      ]);
      return response.json({ orders: documents.map((document) => serialize(document, config.prefix)), pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) } });
    } catch (error) { return next(error); }
  });

  router.post('/', requirePermission(`${config.permission}.create`), async (request, response, next) => {
    try {
      if (request.body?.quotationId) {
        if (!mongoose.Types.ObjectId.isValid(request.body.quotationId)) return response.status(400).json({ message: 'Select a valid quotation.' });
        const quotation = await Quotation.findById(request.body.quotationId).populate('leadId', 'address1 address2 area city state').lean();
        if (!quotation || quotation.status !== 'Accepted') return response.status(400).json({ message: 'Only accepted quotations can be converted.' });
        const canViewQuotation = isAdmin(request.user) || request.permissions?.includes('quotations.viewAll') || (request.permissions?.includes('quotations.view') && String(quotation.createdBy) === String(request.user._id));
        if (!canViewQuotation) return response.status(403).json({ message: 'You do not have access to this quotation.' });
        const origin = { kind, sourceDocumentType: 'quotation', sourceDocumentId: quotation._id };
        const existing = await BillingDocument.findOne(origin).lean();
        if (existing) return response.json({ order: serialize(existing, config.prefix), alreadyExists: true });
        const items = (quotation.items || []).map((item) => ({
          productId: item.productId || null, productName: item.productName || '', productCode: item.productCode || '',
          description: item.description || item.productName || '', unit: item.unit || '', quantity: Number(item.quantity || 0),
          unitPrice: Number(item.unitPrice || 0), taxRate: Number(item.taxRate || 0), lineSubtotal: Number(item.lineSubtotal ?? (Number(item.quantity || 0) * Number(item.unitPrice || 0))),
          discountPercent: Number(item.discountPercent || 0), discountAmount: Number(item.discountAmount || 0),
          lineTotal: Number(item.lineTotal ?? (Number(item.quantity || 0) * Number(item.unitPrice || 0))),
        }));
        const subtotal = Number((quotation.subtotal ?? items.reduce((sum, item) => sum + item.lineTotal, 0)).toFixed(2));
        const freightPacking = Number(quotation.freightPacking || 0);
        const payload = {
          ...origin, customerLeadId: quotation.leadId?._id || quotation.leadId || null, contactPersonId: quotation.contactPersonId || null,
          company: quotation.company || '', contactName: quotation.contactName || '', email: quotation.email || '', phone: quotation.phone || '',
          address: [quotation.leadId?.address1, quotation.leadId?.address2, quotation.leadId?.area, quotation.leadId?.city, quotation.leadId?.state].filter(Boolean).join(', '),
          items, ...documentTotals(items, freightPacking, quotation.amount ?? subtotal + freightPacking),
          generalDiscountPercent: quotation.generalDiscountPercent || 0, generalDiscountAmount: quotation.generalDiscountAmount || 0, freightPacking,
          orderDate: quotation.quotationDate || new Date(), status: 'Pending', notes: quotation.notes || '', source: 'quotation-conversion', createdBy: request.user._id,
        };
        try {
          const document = await BillingDocument.create(payload);
          return response.status(201).json({ order: serialize(document.toObject(), config.prefix), alreadyExists: false });
        } catch (error) {
          if (error.code !== 11000) throw error;
          const duplicate = await BillingDocument.findOne(origin).lean();
          return response.json({ order: serialize(duplicate, config.prefix), alreadyExists: true });
        }
      }
      const data = normalize(request.body);
      const error = validate(data) || await validateCustomer(data, request, config.permission);
      if (error) return response.status(400).json({ message: error });
      delete data.invalidItems;
      const document = await BillingDocument.create({ ...data, kind, createdBy: request.user._id });
      return response.status(201).json({ order: serialize(document.toObject(), config.prefix) });
    } catch (error) { return next(error); }
  });

  if (kind === 'proforma') router.post('/:id/convert-to-invoice', requirePermission('proformaInvoices.view'), requirePermission('invoices.create'), async (request, response, next) => {
    try {
      const source = await BillingDocument.findOne({ ...scope(request), _id: request.params.id }).lean();
      if (!source) return response.status(404).json({ message: 'Proforma invoice not found.' });
      if (!source.items?.length) return response.status(400).json({ message: 'Add products to the proforma invoice before converting it.' });
      const origin = { kind: 'invoice', sourceDocumentType: 'proforma', sourceDocumentId: source._id };
      const serializeInvoice = (document) => serialize(document, 'INV');
      const existing = await BillingDocument.findOne(origin).lean();
      if (existing) return response.json({ order: serializeInvoice(existing), alreadyExists: true });
      const sourceGeneralDiscountAmount = savedGeneralDiscount(source);
      const sourceProductsAmount = (source.items || []).reduce((sum, item) => sum + Number(item.lineTotal || 0), 0);
      const payload = {
        ...origin, customerLeadId: source.customerLeadId || null, contactPersonId: source.contactPersonId || null,
        company: source.company, contactName: source.contactName, email: source.email, phone: source.phone, address: source.address,
        items: source.items.map((item) => item.toObject ? item.toObject() : item),
        ...(source.taxAmount == null ? documentTotals(source.items, Number(source.freightPacking || 0), source.amount) : { subtotal: source.subtotal, taxAmount: source.taxAmount, amount: source.amount }),
        generalDiscountAmount: sourceGeneralDiscountAmount,
        generalDiscountPercent: sourceProductsAmount > 0 ? Number((sourceGeneralDiscountAmount / sourceProductsAmount * 100).toFixed(6)) : 0,
        freightPacking: source.freightPacking,
        orderDate: new Date(), status: 'Pending', notes: source.notes || '', source: 'proforma-conversion', createdBy: request.user._id,
      };
      try {
        const created = await BillingDocument.create(payload);
        return response.status(201).json({ order: serializeInvoice(created.toObject()), alreadyExists: false });
      } catch (error) {
        if (error.code !== 11000) throw error;
        const duplicate = await BillingDocument.findOne(origin).lean();
        return response.json({ order: serializeInvoice(duplicate), alreadyExists: true });
      }
    } catch (error) { return next(error); }
  });

  router.put('/:id', requirePermission(`${config.permission}.edit`), async (request, response, next) => {
    try {
      const data = normalize(request.body);
      const error = validate(data) || await validateCustomer(data, request, config.permission);
      if (error) return response.status(400).json({ message: error });
      delete data.invalidItems;
      const document = await BillingDocument.findOneAndUpdate({ ...scope(request), _id: request.params.id }, data, { new: true, runValidators: true }).populate('createdBy', 'name');
      if (!document) return response.status(404).json({ message: `${config.label} not found.` });
      return response.json({ order: serialize(document.toObject(), config.prefix) });
    } catch (error) { return next(error); }
  });

  router.post('/:id/send-email', requireAnyPermission(`${config.permission}.create`, `${config.permission}.edit`), documentPdfUpload, async (request, response, next) => {
    try {
      const document = await BillingDocument.findOne({ ...scope(request), _id: request.params.id });
      if (!document) return response.status(404).json({ message: `${config.label} not found.` });
      const number = serialize(document.toObject(), config.prefix).orderNumber;
      const recipient = await sendDocumentPdfEmail({ document, pdf: request.file?.buffer, label: config.label, number });
      document.sentAt = new Date();
      await document.save();
      await document.populate('createdBy', 'name');
      return response.json({ order: serialize(document.toObject(), config.prefix), message: `${config.label} emailed to ${recipient}.` });
    } catch (error) {
      if (error.status === 400) return response.status(400).json({ message: error.message });
      if (error.message === 'SMTP configuration is missing.') return response.status(400).json({ message: `SMTP is not configured. Save email settings before sending ${config.label.toLowerCase()}s.` });
      return next(error);
    }
  });

  router.patch('/:id/status', requirePermission(`${config.permission}.edit`), async (request, response, next) => {
    try {
      const status = String(request.body?.status || '');
      if (!statuses.includes(status)) return response.status(400).json({ message: 'Choose a valid status.' });
      const document = await BillingDocument.findOneAndUpdate({ ...scope(request), _id: request.params.id }, { $set: { status } }, { new: true, runValidators: true }).populate('createdBy', 'name');
      if (!document) return response.status(404).json({ message: `${config.label} not found.` });
      return response.json({ order: serialize(document.toObject(), config.prefix) });
    } catch (error) { return next(error); }
  });

  router.delete('/:id', requirePermission(`${config.permission}.delete`), async (request, response, next) => {
    try {
      const document = await BillingDocument.findOneAndDelete({ ...scope(request), _id: request.params.id });
      if (!document) return response.status(404).json({ message: `${config.label} not found.` });
      return response.json({ message: `${config.label} deleted.` });
    } catch (error) { return next(error); }
  });

  return router;
}
