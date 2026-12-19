import { Router } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import nodemailer from 'nodemailer';
import Quotation from '../models/Quotation.js';
import QuotationCounter from '../models/QuotationCounter.js';
import Product from '../models/Product.js';
import Lead from '../models/Lead.js';
import SalesOrder from '../models/SalesOrder.js';
import BillingDocument from '../models/BillingDocument.js';
import { requireAuth, requireAnyPermission, requirePermission } from '../middleware/auth.js';
import { getEffectiveSmtpSettings } from '../services/smtpSettings.js';

const router = Router();
const isAdmin = (user) => [1, 3].includes(user.role);
const statuses = ['Draft', 'Sent', 'Accepted', 'Rejected'];
const quotationPdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } }).single('pdf');

function quotationNumber(quotation) {
  const year = quotation.quotationYear || new Date(quotation.quotationDate || quotation.createdAt).getFullYear();
  const initial = String(quotation.creatorInitial || 'J').trim().charAt(0).toUpperCase();
  const revision = quotation.revisionNumber > 0 ? `/R${quotation.revisionNumber}` : '';
  return `JB/QTN/${year}/${quotation.serialNumber || 1}/${initial}${revision}`;
}

function normalizeIndianMobile(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (/^\d{10}$/.test(digits)) return `+91${digits}`;
  if (/^91\d{10}$/.test(digits)) return `+${digits}`;
  return raw;
}

function serializeQuotation(quotation) {
  const populatedLead = quotation.leadId && typeof quotation.leadId === 'object' && quotation.leadId._id ? quotation.leadId : null;
  return {
    _id: quotation._id,
    leadId: quotation.leadId?._id || quotation.leadId,
    leadName: quotation.leadId?.company || quotation.company || '',
    leadAddress: populatedLead ? {
      address1: populatedLead.address1 || '',
      address2: populatedLead.address2 || '',
      area: populatedLead.area || '',
      city: populatedLead.city || '',
      state: populatedLead.state || '',
    } : null,
    revisedFrom: quotation.revisedFrom?._id || quotation.revisedFrom || null,
    revisionRoot: quotation.revisionRoot?._id || quotation.revisionRoot || null,
    revisionNumber: quotation.revisionNumber || 0,
    quotationYear: quotation.quotationYear || null,
    serialNumber: quotation.serialNumber || null,
    creatorInitial: quotation.creatorInitial || '',
    contactName: quotation.contactName || quotation.customerName || '',
    contactPersonId: quotation.contactPersonId || null,
    contactRole: quotation.contactRole || '',
    company: quotation.company || '',
    email: quotation.email || '',
    phone: quotation.phone || '',
    notes: quotation.notes || '',
    items: quotation.items || [],
    subtotal: quotation.subtotal ?? quotation.amount,
    freightPacking: quotation.freightPacking || 0,
    discountPercent: quotation.discountPercent || 0,
    discountAmount: quotation.discountAmount || 0,
    generalDiscountPercent: quotation.generalDiscountPercent || 0,
    generalDiscountAmount: quotation.generalDiscountAmount || 0,
    amount: quotation.amount,
    quotationDate: quotation.quotationDate || quotation.createdAt,
    status: quotation.status,
    createdBy: quotation.createdBy?._id || quotation.createdBy,
    createdByName: quotation.createdBy?.name || '',
    createdByPhone: quotation.createdBy?.phone || '',
    createdByEmail: quotation.createdBy?.email || '',
    createdAt: quotation.createdAt,
    updatedAt: quotation.updatedAt,
  };
}

async function normalizeQuotation(body = {}) {
  const requestedItems = Array.isArray(body.items) ? body.items : [];
  const productIds = [...new Set(requestedItems.map((item) => String(item.productId || '')).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
  const products = await Product.find({ _id: { $in: productIds }, isActive: true }).lean();
  const productMap = new Map(products.map((product) => [String(product._id), product]));
  const items = requestedItems.map((item) => {
    const product = productMap.get(String(item.productId));
    const quantity = Number(item.quantity);
    const productName = String(product ? product.description || product.name : item.productName || '').trim();
    if (!productName || !Number.isFinite(quantity) || quantity <= 0) return null;
    const unitPrice = Number(product ? product.finalRate ?? product.mrp ?? product.salePrice : item.unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) return null;
    const requestedTaxRate = Number(product ? product.taxRate ?? 0 : item.taxRate ?? 18);
    if (!Number.isFinite(requestedTaxRate) || requestedTaxRate < 0 || requestedTaxRate > 100) return null;
    const lineSubtotal = Number((quantity * unitPrice).toFixed(2));
    const usesDiscountAmount = item.discountMode === 'amount';
    const requestedDiscountPercent = Number(item.discountPercent || 0);
    const safeDiscountPercent = Number.isFinite(requestedDiscountPercent) ? Math.min(Math.max(requestedDiscountPercent, 0), 100) : 0;
    const requestedDiscountAmount = Number(item.discountAmount || 0);
    const discountAmount = usesDiscountAmount && Number.isFinite(requestedDiscountAmount)
      ? Number(Math.min(Math.max(requestedDiscountAmount, 0), lineSubtotal).toFixed(2))
      : Number((lineSubtotal * safeDiscountPercent / 100).toFixed(2));
    const discountPercent = lineSubtotal > 0 ? Number(((discountAmount / lineSubtotal) * 100).toFixed(6)) : 0;
    const lineTotal = Number((lineSubtotal - discountAmount).toFixed(2));
    const description = String(item.description ?? product?.description ?? productName).trim();
    const productCode = product?.partCode || product?.code || '';
    return { productId: product?._id || null, productName, productCode, description, unit: product?.unit || 'Nos.', quantity, unitPrice, taxRate: requestedTaxRate, lineSubtotal, discountPercent, discountAmount, lineTotal };
  }).filter(Boolean);
  const subtotal = Number(items.reduce((total, item) => total + item.lineSubtotal, 0).toFixed(2));
  const discountAmount = Number(items.reduce((total, item) => total + item.discountAmount, 0).toFixed(2));
  const discountPercent = subtotal > 0 ? Number(((discountAmount / subtotal) * 100).toFixed(6)) : 0;
  const productsAmount = Number(items.reduce((total, item) => total + item.lineTotal, 0).toFixed(2));
  const usesGeneralDiscountAmount = body.generalDiscountMode === 'amount';
  const requestedGeneralDiscountPercent = Number(body.generalDiscountPercent || 0);
  const safeGeneralDiscountPercent = Number.isFinite(requestedGeneralDiscountPercent) ? Math.min(Math.max(requestedGeneralDiscountPercent, 0), 100) : 0;
  const requestedGeneralDiscountAmount = Number(body.generalDiscountAmount || 0);
  const generalDiscountAmount = usesGeneralDiscountAmount && Number.isFinite(requestedGeneralDiscountAmount)
    ? Number(Math.min(Math.max(requestedGeneralDiscountAmount, 0), productsAmount).toFixed(2))
    : Number((productsAmount * safeGeneralDiscountPercent / 100).toFixed(2));
  const generalDiscountPercent = productsAmount > 0 ? Number(((generalDiscountAmount / productsAmount) * 100).toFixed(6)) : 0;
  const requestedFreightPacking = Number(body.freightPacking || 0);
  const freightPacking = Number((Number.isFinite(requestedFreightPacking) ? Math.max(requestedFreightPacking, 0) : 0).toFixed(2));
  return {
    leadId: String(body.leadId || '').trim(),
    contactName: String(body.contactName || body.customerName || '').trim(),
    contactPersonId: String(body.contactPersonId || '').trim() || null,
    contactRole: String(body.contactRole || '').trim(),
    company: String(body.company || '').trim(),
    email: String(body.email || '').trim().toLowerCase(),
    phone: normalizeIndianMobile(body.phone),
    notes: String(body.notes || '').trim(),
    items,
    subtotal,
    freightPacking,
    discountPercent,
    discountAmount,
    generalDiscountPercent,
    generalDiscountAmount,
    amount: Number((productsAmount - generalDiscountAmount + freightPacking).toFixed(2)),
    quotationDate: body.quotationDate ? new Date(body.quotationDate) : new Date(),
    status: String(body.status || 'Draft').trim(),
  };
}

function validateQuotation(quotation) {
  if (!mongoose.Types.ObjectId.isValid(quotation.leadId)) return 'Please select a valid lead.';
  if (quotation.contactPersonId && !mongoose.Types.ObjectId.isValid(quotation.contactPersonId)) return 'Please select a valid person.';
  if (quotation.phone && !/^\+91\d{10}$/.test(quotation.phone)) return 'Enter a valid 10-digit Indian mobile number.';
  if (!quotation.items.length) return 'Please add at least one valid product with a name, quantity, and rate.';
  if (Number.isNaN(quotation.quotationDate.getTime())) return 'Please select a valid quotation date.';
  if (!statuses.includes(quotation.status)) return 'Please select a valid quotation status.';
  return null;
}

router.use(requireAuth);

function quotationScope(request) {
  return isAdmin(request.user) || request.permissions?.includes('quotations.viewAll') ? {} : { createdBy: request.user._id };
}

function leadScope(request, leadId) {
  return isAdmin(request.user) || request.permissions?.includes('leads.viewAll') || request.permissions?.includes('quotations.viewAll')
    ? { _id: leadId }
    : { _id: leadId, assignedTo: request.user._id };
}

async function assignLegacyQuotationNumbers() {
  const unnumbered = await Quotation.find({
    revisionNumber: 0,
    $or: [{ serialNumber: { $exists: false } }, { serialNumber: null }],
  }).populate('createdBy', 'name').sort({ quotationDate: 1, createdAt: 1 }).lean();
  for (const quotation of unnumbered) {
    const quotationYear = new Date(quotation.quotationDate || quotation.createdAt).getFullYear();
    const counter = await QuotationCounter.findOneAndUpdate(
      { _id: `quotation-${quotationYear}` },
      { $inc: { sequence: 1 } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
    const creatorInitial = String(quotation.createdBy?.name || 'J').trim().charAt(0).toUpperCase();
    const result = await Quotation.updateOne(
      { _id: quotation._id, $or: [{ serialNumber: { $exists: false } }, { serialNumber: null }] },
      { $set: { quotationYear, serialNumber: counter.sequence, creatorInitial } },
    );
    if (result.modifiedCount) {
      await Quotation.updateMany(
        { revisionRoot: quotation._id, $or: [{ serialNumber: { $exists: false } }, { serialNumber: null }] },
        { $set: { quotationYear, serialNumber: counter.sequence, creatorInitial } },
      );
    }
  }
}

router.get('/summary', requirePermission('quotations.view'), async (request, response, next) => {
  try {
    const filter = quotationScope(request);
    const [total, sent, draft, revisions] = await Promise.all([
      Quotation.countDocuments(filter),
      Quotation.countDocuments({ ...filter, status: 'Sent' }),
      Quotation.countDocuments({ ...filter, status: 'Draft' }),
      Quotation.countDocuments({ ...filter, revisionNumber: { $gt: 0 } }),
    ]);
    return response.json({ summary: { total, sent, draft, revisions } });
  } catch (error) { return next(error); }
});

router.get('/pricing-history', requirePermission('quotations.view'), async (request, response, next) => {
  try {
    const { leadId, productId, productCode } = request.query;
    if (!mongoose.Types.ObjectId.isValid(leadId) || !mongoose.Types.ObjectId.isValid(productId)) return response.status(400).json({ message: 'A valid customer and product are required.' });
    const productFilter = { $or: [{ 'items.productId': productId }, { 'items.productCode': String(productCode || '').trim() }] };
    // Pricing is customer history, so it must not be hidden just because a
    // different team member created the order or quotation.
    const [salesOrders, quotations] = await Promise.all([
      SalesOrder.find({ $and: [{ $or: [{ leadId }, { customerLeadId: leadId }] }, productFilter] }).sort({ orderDate: -1, createdAt: -1 }).limit(5).lean(),
      Quotation.find({ leadId, ...productFilter }).sort({ quotationDate: -1, createdAt: -1 }).limit(5).lean(),
    ]);
    const suggestions = [...salesOrders.map((record) => ({ record, source: 'salesOrder' })), ...quotations.map((record) => ({ record, source: 'quotation' }))]
      .map(({ record, source }) => {
        const item = record.items.find((entry) => String(entry.productId) === String(productId) || (productCode && entry.productCode === productCode));
        const quantity = Number(item?.quantity || 0);
        const unitPrice = quantity > 0 ? Number((Number(item.lineTotal ?? (quantity * item.unitPrice)) / quantity).toFixed(2)) : Number(item?.unitPrice || 0);
        return { unitPrice, source };
      })
      .filter((item, index, list) => Number.isFinite(item.unitPrice) && !list.slice(0, index).some((previous) => previous.unitPrice === item.unitPrice));
    return response.json({ suggestions });
  } catch (error) { return next(error); }
});

router.get('/', requirePermission('quotations.view'), async (request, response, next) => {
  try {
    await assignLegacyQuotationNumbers();
    const statusFilter = request.query.status;
    if (statusFilter && !['All', ...statuses, 'Revised'].includes(statusFilter)) return response.status(400).json({ message: 'Invalid quotation status filter.' });
    const filter = quotationScope(request);
    const queryConditions = [];
    if (request.query.search?.trim()) {
      const escapedSearch = request.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      queryConditions.push({ $or: [
        { contactName: { $regex: escapedSearch, $options: 'i' } },
        { customerName: { $regex: escapedSearch, $options: 'i' } },
        { company: { $regex: escapedSearch, $options: 'i' } },
        { email: { $regex: escapedSearch, $options: 'i' } },
        { phone: { $regex: escapedSearch, $options: 'i' } },
        { 'items.productName': { $regex: escapedSearch, $options: 'i' } },
        { 'items.productCode': { $regex: escapedSearch, $options: 'i' } },
      ] });
    }
    if (request.query.leadId) {
      if (!mongoose.Types.ObjectId.isValid(request.query.leadId)) return response.status(400).json({ message: 'Invalid lead.' });
      filter.leadId = request.query.leadId;
    }
    if (request.query.dateFrom || request.query.dateTo) {
      const dateRange = {};
      if (request.query.dateFrom) dateRange.$gte = new Date(`${request.query.dateFrom}T00:00:00.000Z`);
      if (request.query.dateTo) dateRange.$lt = new Date(`${request.query.dateTo}T00:00:00.000Z`);
      if (!Number.isNaN(dateRange.$gte?.getTime()) && !Number.isNaN(dateRange.$lt?.getTime())) {
        queryConditions.push({ $or: [{ quotationDate: dateRange }, { quotationDate: { $exists: false }, createdAt: dateRange }] });
      }
    }
    if (queryConditions.length) filter.$and = queryConditions;
    const page = Math.max(Number.parseInt(request.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(request.query.limit, 10) || 10, 1), 100);
    let total;
    let quotations;
    if (statusFilter) {
      const latestFilter = { ...filter };
      if (statusFilter === 'Revised') latestFilter.revisionNumber = { $gt: 0 };
      else if (statusFilter !== 'All') latestFilter.status = statusFilter;
      const [result] = await Quotation.aggregate([
        { $match: quotationScope(request) },
        { $addFields: { groupRoot: { $ifNull: ['$revisionRoot', '$_id'] } } },
        { $sort: { revisionNumber: -1, createdAt: -1, _id: -1 } },
        { $group: { _id: '$groupRoot', latest: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$latest' } },
        { $match: latestFilter },
        { $sort: { createdAt: -1, _id: -1 } },
        { $facet: {
          metadata: [{ $count: 'total' }],
          page: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: { _id: 1, revisionRoot: 1 } }],
        } },
      ]);
      total = result.metadata[0]?.total || 0;
      const roots = result.page.map((item) => item.revisionRoot || item._id);
      quotations = roots.length ? await Quotation.find({
        ...quotationScope(request),
        $or: [{ _id: { $in: roots } }, { revisionRoot: { $in: roots } }],
      }).populate('createdBy', 'name phone email').populate('leadId', 'name company address1 address2 area city state').lean() : [];
    } else {
      total = await Quotation.countDocuments(filter);
      quotations = await Quotation.find(filter).populate('createdBy', 'name phone email').populate('leadId', 'name company address1 address2 area city state').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean();
    }
    const quotationIds = quotations.map((quotation) => quotation._id);
    const salesOrders = quotationIds.length ? await SalesOrder.find({ quotationId: { $in: quotationIds } }).select('_id quotationId').lean() : [];
    const salesOrderIds = salesOrders.map((order) => order._id);
    const proformas = salesOrderIds.length ? await BillingDocument.find({ kind: 'proforma', sourceDocumentType: 'salesOrder', sourceDocumentId: { $in: salesOrderIds } }).select('_id sourceDocumentId').lean() : [];
    const proformaIds = proformas.map((document) => document._id);
    const invoices = proformaIds.length ? await BillingDocument.find({ kind: 'invoice', sourceDocumentType: 'proforma', sourceDocumentId: { $in: proformaIds } }).select('_id sourceDocumentId').lean() : [];
    const directDocuments = quotationIds.length ? await BillingDocument.find({ kind: { $in: ['proforma', 'invoice'] }, sourceDocumentType: 'quotation', sourceDocumentId: { $in: quotationIds } }).select('_id kind sourceDocumentId').lean() : [];
    const proformaBySalesOrder = new Map(proformas.map((document) => [String(document.sourceDocumentId), String(document._id)]));
    const invoiceByProforma = new Map(invoices.map((document) => [String(document.sourceDocumentId), String(document._id)]));
    const directByQuotation = new Map(directDocuments.map((document) => [`${String(document.sourceDocumentId)}:${document.kind}`, String(document._id)]));
    const salesOrderByQuotation = new Map(salesOrders.map((order) => [String(order.quotationId), String(order._id)]));
    const conversionByQuotation = new Map(quotations.map((quotation) => {
      const salesOrderId = salesOrderByQuotation.get(String(quotation._id)) || null;
      const proformaInvoiceId = directByQuotation.get(`${String(quotation._id)}:proforma`) || (salesOrderId ? proformaBySalesOrder.get(salesOrderId) || null : null);
      const invoiceId = directByQuotation.get(`${String(quotation._id)}:invoice`) || (proformaInvoiceId ? invoiceByProforma.get(proformaInvoiceId) || null : null);
      const conversionStage = invoiceId ? 'invoice' : proformaInvoiceId ? 'proforma' : salesOrderId ? 'salesOrder' : 'quotation';
      return [String(quotation._id), { conversionStage, salesOrderId, proformaInvoiceId, invoiceId }];
    }));
    const summary = {
      total: quotations.length,
      sent: quotations.filter((item) => item.status === 'Sent').length,
      draft: quotations.filter((item) => item.status === 'Draft').length,
      revisions: quotations.filter((item) => item.revisionNumber > 0).length,
    };
    return response.json({ quotations: quotations.map((quotation) => ({ ...serializeQuotation(quotation), ...conversionByQuotation.get(String(quotation._id)) })), summary, scope: isAdmin(request.user) ? 'all' : 'own', pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) } });
  } catch (error) { return next(error); }
});

router.post('/', requirePermission('quotations.create'), async (request, response, next) => {
  try {
    const quotationData = await normalizeQuotation(request.body);
    const validationError = validateQuotation(quotationData);
    if (validationError) return response.status(400).json({ message: validationError });
    const lead = await Lead.findOne(leadScope(request, quotationData.leadId)).lean();
    if (!lead) return response.status(404).json({ message: 'Lead not found or is not available to you.' });
    if (quotationData.contactPersonId && !lead.companyPersons?.some((person) => String(person._id) === quotationData.contactPersonId)) return response.status(400).json({ message: 'The selected person does not belong to this lead.' });
    let revisedFrom = null;
    let revisionRoot = null;
    let revisionNumber = 0;
    let quotationYear;
    let serialNumber;
    let creatorInitial;
    if (request.body?.revisedFromId) {
      if (!mongoose.Types.ObjectId.isValid(request.body.revisedFromId)) return response.status(400).json({ message: 'Invalid quotation to revise.' });
      const source = await Quotation.findOne({ ...quotationScope(request), _id: request.body.revisedFromId, leadId: quotationData.leadId }).lean();
      if (!source) return response.status(404).json({ message: 'The original quotation was not found for this lead.' });
      revisedFrom = source._id;
      revisionRoot = source.revisionRoot || source._id;
      const latestRevision = await Quotation.findOne({ ...quotationScope(request), revisionRoot }).sort({ revisionNumber: -1 }).select('revisionNumber').lean();
      revisionNumber = Math.max(source.revisionNumber || 0, latestRevision?.revisionNumber || 0) + 1;
      quotationYear = source.quotationYear || new Date(source.quotationDate || source.createdAt).getFullYear();
      serialNumber = source.serialNumber;
      creatorInitial = source.creatorInitial || String(request.user.name || 'J').trim().charAt(0).toUpperCase();
    } else {
      quotationYear = quotationData.quotationDate.getFullYear();
      const counter = await QuotationCounter.findOneAndUpdate(
        { _id: `quotation-${quotationYear}` },
        { $inc: { sequence: 1 } },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      );
      serialNumber = counter.sequence;
      creatorInitial = String(request.user.name || 'J').trim().charAt(0).toUpperCase();
    }
    const quotation = await Quotation.create({ ...quotationData, revisedFrom, revisionRoot, revisionNumber, quotationYear, serialNumber, creatorInitial, createdBy: request.user._id });
    await Lead.updateOne({ _id: lead._id }, { $set: { stage: 'Quotation', status: 'Quotation' } });
    await quotation.populate([{ path: 'createdBy', select: 'name phone email' }, { path: 'leadId', select: 'name company address1 address2 area city state' }]);
    return response.status(201).json({ quotation: serializeQuotation(quotation.toObject()) });
  } catch (error) { return next(error); }
});

router.put('/:id', requirePermission('quotations.edit'), async (request, response, next) => {
  try {
    const filter = { ...quotationScope(request), _id: request.params.id };
    const quotationData = await normalizeQuotation(request.body);
    const validationError = validateQuotation(quotationData);
    if (validationError) return response.status(400).json({ message: validationError });
    const lead = await Lead.findOne(leadScope(request, quotationData.leadId)).lean();
    if (!lead) return response.status(404).json({ message: 'Lead not found or is not available to you.' });
    if (quotationData.contactPersonId && !lead.companyPersons?.some((person) => String(person._id) === quotationData.contactPersonId)) return response.status(400).json({ message: 'The selected person does not belong to this lead.' });
    const quotation = await Quotation.findOneAndUpdate(filter, quotationData, { new: true, runValidators: true }).populate([{ path: 'createdBy', select: 'name phone email' }, { path: 'leadId', select: 'name company address1 address2 area city state' }]);
    if (!quotation) return response.status(404).json({ message: 'Quotation not found.' });
    return response.json({ quotation: serializeQuotation(quotation.toObject()) });
  } catch (error) { return next(error); }
});

router.patch('/:id/notes', requirePermission('quotations.edit'), async (request, response, next) => {
  try {
    const notes = String(request.body?.notes || '').trim();
    if (notes.length > 3000) return response.status(400).json({ message: 'Internal notes cannot exceed 3,000 characters.' });
    const quotation = await Quotation.findOneAndUpdate(
      { ...quotationScope(request), _id: request.params.id },
      { $set: { notes } },
      { new: true, runValidators: true },
    ).populate([{ path: 'createdBy', select: 'name phone email' }, { path: 'leadId', select: 'name company address1 address2 area city state' }]);
    if (!quotation) return response.status(404).json({ message: 'Quotation not found.' });
    return response.json({ quotation: serializeQuotation(quotation.toObject()) });
  } catch (error) { return next(error); }
});

router.post('/:id/send-email', requireAnyPermission('quotations.create', 'quotations.edit'), quotationPdfUpload, async (request, response, next) => {
  try {
    const quotation = await Quotation.findOne({ ...quotationScope(request), _id: request.params.id });
    if (!quotation) return response.status(404).json({ message: 'Quotation not found.' });
    const recipient = String(quotation.email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) return response.status(400).json({ message: 'Add a valid email address to the quotation before sending.' });
    const pdf = request.file?.buffer;
    if (!pdf || pdf.subarray(0, 5).toString() !== '%PDF-') return response.status(400).json({ message: 'A valid quotation PDF is required.' });
    const settings = await getEffectiveSmtpSettings();
    const number = quotationNumber(quotation);
    const transporter = nodemailer.createTransport({ host: settings.host, port: settings.port, secure: settings.secure, auth: { user: settings.username, pass: settings.password } });
    await transporter.sendMail({
      from: settings.from,
      to: recipient,
      subject: `Quotation ${number} from JB Corporation`,
      text: `Dear ${quotation.contactName || 'Customer'},\n\nPlease find attached quotation ${number} for ${quotation.company || 'your company'}.\n\nRegards,\nJB Corporation`,
      attachments: [{ filename: `${number.replaceAll('/', '-')}.pdf`, content: pdf, contentType: 'application/pdf' }],
    });
    if (quotation.status === 'Draft') quotation.status = 'Sent';
    if (!quotation.sentAt) quotation.sentAt = new Date();
    await quotation.save();
    await quotation.populate([{ path: 'createdBy', select: 'name phone email' }, { path: 'leadId', select: 'name company address1 address2 area city state' }]);
    return response.json({ quotation: serializeQuotation(quotation.toObject()), message: `Quotation emailed to ${recipient}.` });
  } catch (error) {
    if (error.message === 'SMTP configuration is missing.') return response.status(400).json({ message: 'SMTP is not configured. Save email settings before sending quotations.' });
    return next(error);
  }
});

router.patch('/:id/status', async (request, response, next) => {
  try {
    const status = request.body?.status;
    if (!statuses.includes(status)) return response.status(400).json({ message: 'Please select a valid quotation status.' });
    if (Array.isArray(request.permissions) && !request.permissions.includes('quotations.edit')) return response.status(403).json({ message: 'You do not have permission to edit quotations.' });
    const filter = { ...quotationScope(request), _id: request.params.id };
    const quotation = await Quotation.findOneAndUpdate(filter, { $set: { status } }, { new: true, runValidators: true }).populate([{ path: 'createdBy', select: 'name phone email' }, { path: 'leadId', select: 'name company address1 address2 area city state' }]);
    if (!quotation) return response.status(404).json({ message: 'Quotation not found.' });
    if (status === 'Sent' && !quotation.sentAt) {
      const sentAt = new Date();
      await Quotation.updateOne({ _id: quotation._id, sentAt: null }, { $set: { sentAt } });
      quotation.sentAt = sentAt;
    }
    return response.json({ quotation: serializeQuotation(quotation.toObject()) });
  } catch (error) { return next(error); }
});

router.delete('/:id', requirePermission('quotations.delete'), async (request, response, next) => {
  try {
    const filter = { ...quotationScope(request), _id: request.params.id };
    const quotation = await Quotation.findOneAndDelete(filter);
    if (!quotation) return response.status(404).json({ message: 'Quotation not found.' });
    return response.json({ message: 'Quotation deleted successfully.' });
  } catch (error) { return next(error); }
});

export default router;
