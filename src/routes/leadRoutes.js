import { Router } from 'express';
import Lead from '../models/Lead.js';
import User from '../models/User.js';
import { requireAuth, requireAnyPermission } from '../middleware/auth.js';
import { sendWhatsAppMessage } from '../services/whatsapp.js';
import { hasInvalidCompanyPersonEmail, normalizeCompanyPersons, serializeCompanyPersons } from '../utils/companyPersons.js';
import { createSalesOrderForLead } from '../services/salesOrders.js';

const router = Router();
const isAdmin = (user) => [1, 3].includes(user.role);
const canViewAll = (request, module) => isAdmin(request.user) || request.permissions?.includes(`${module}.viewAll`);

function requireAdmin(request, response, next) {
  if (!isAdmin(request.user)) return response.status(403).json({ message: 'Only administrators can manage leads.' });
  return next();
}

function serializeLead(lead) {
  const savedPeople = serializeCompanyPersons(lead.companyPersons);
  const companyPersons = savedPeople.length ? savedPeople : serializeCompanyPersons([{
    name: lead.name,
    email: lead.email,
    number: lead.phone,
  }]);
  return {
    _id: lead._id,
    company: lead.company || lead.name || 'N/A',
    gstNumber: lead.gstNumber || '',
    address1: lead.address1 || '', address2: lead.address2 || '', area: lead.area || '', city: lead.city || '', state: lead.state || '', website: lead.website || '',
    customerType: lead.customerType || '', segment: lead.segment || '', companyPersons, leadSource: lead.leadSource || lead.source || '', stage: lead.stage || lead.status || 'New',
    whatsappIdentity: lead.whatsappIdentity || '',
    source: lead.leadSource || lead.source || 'Website',
    status: lead.stage || lead.status || 'New',
    priority: lead.priority || 'Medium',
    nextFollowUp: lead.nextFollowUp || null,
    followUps: lead.followUps || [],
    assignedTo: lead.assignedTo?._id || lead.assignedTo,
    assignedName: lead.assignedTo?.name || 'Unassigned',
    createdAt: lead.createdAt,
    updatedAt: lead.updatedAt,
  };
}

router.get('/', requireAuth, requireAnyPermission('leads.view', 'customers.view', 'quotations.view', 'salesOrders.view'), async (request, response, next) => {
  try {
    const { status, search, dateFrom, dateTo } = request.query;
    const page = Math.max(Number.parseInt(request.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(request.query.limit, 10) || 20, 1), 100);
    const isLeadOrCustomerView = request.permissions?.includes('leads.view') || request.permissions?.includes('customers.view');
    const hasTeamScope = canViewAll(request, 'leads') || canViewAll(request, 'customers') || canViewAll(request, 'salesOrders');
    const filter = hasTeamScope ? {} : isLeadOrCustomerView ? { createdBy: request.user._id } : { assignedTo: request.user._id };
    const validStatuses = ['New', 'Quotation', 'Followup', 'Performa-Invoice', 'Done', 'Lost'];

    if (status && status !== 'All' && validStatuses.includes(status)) filter.status = status;
    if (search?.trim()) {
      const escapedSearch = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { name: { $regex: escapedSearch, $options: 'i' } },
        { company: { $regex: escapedSearch, $options: 'i' } }, { city: { $regex: escapedSearch, $options: 'i' } },
        { email: { $regex: escapedSearch, $options: 'i' } },
        { phone: { $regex: escapedSearch, $options: 'i' } },
        { 'companyPersons.name': { $regex: escapedSearch, $options: 'i' } },
        { 'companyPersons.role': { $regex: escapedSearch, $options: 'i' } },
        { 'companyPersons.number': { $regex: escapedSearch, $options: 'i' } },
        { 'companyPersons.email': { $regex: escapedSearch, $options: 'i' } },
        { 'companyPersons.designation': { $regex: escapedSearch, $options: 'i' } },
        { 'companyPersons.contactNumber': { $regex: escapedSearch, $options: 'i' } },
      ];
    }
    if (dateFrom || dateTo) {
      filter.createdAt = {};
      if (dateFrom) filter.createdAt.$gte = new Date(`${dateFrom}T00:00:00.000Z`);
      if (dateTo) filter.createdAt.$lt = new Date(`${dateTo}T00:00:00.000Z`);
      if (Number.isNaN(filter.createdAt.$gte?.getTime()) || Number.isNaN(filter.createdAt.$lt?.getTime())) delete filter.createdAt;
    }

    const [total, leads] = await Promise.all([
      Lead.countDocuments(filter),
      Lead.find(filter).populate('assignedTo', 'name').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    ]);
    return response.json({
      leads: leads.map(serializeLead),
      scope: hasTeamScope ? 'all-users' : isLeadOrCustomerView ? 'own' : 'assigned',
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  } catch (error) { return next(error); }
});

router.post('/', requireAuth, requireAnyPermission('leads.create'), async (request, response, next) => {
  try {
    const { company, gstNumber, address1, address2, area, city, state, website, customerType, segment, companyPersons, leadSource, source, stage, status, priority, nextFollowUp, assignedTo } = request.body || {};
    const normalizedCompanyPersons = normalizeCompanyPersons(companyPersons);
    if (hasInvalidCompanyPersonEmail(normalizedCompanyPersons)) return response.status(400).json({ message: 'Enter a valid email address for each person.' });
    if (!normalizedCompanyPersons.length || normalizedCompanyPersons.some((person) => !person.number)) return response.status(400).json({ message: 'A phone number is required for each person.' });
    const selectedAssignee = isAdmin(request.user) ? assignedTo : request.user._id;
    if (!selectedAssignee) return response.status(400).json({ message: 'An assigned user is required.' });
    const assignee = await User.findById(selectedAssignee).select('_id name').lean();
    if (!assignee) return response.status(404).json({ message: 'Assigned user was not found.' });
    const followUps = [];
    const lead = await Lead.create({ company: company?.trim(), gstNumber: gstNumber || '', address1, address2, area, city, state, website, customerType, segment, companyPersons: normalizedCompanyPersons, leadSource: leadSource || source || '', source: leadSource || source || '', stage: stage || status || 'New', status: stage || status || 'New', priority: priority || 'Medium', nextFollowUp: nextFollowUp || undefined, followUps, assignedTo: assignee._id, createdBy: request.user._id });
    const salesOrderResult = lead.stage === 'Done' ? await createSalesOrderForLead(lead.toObject(), request.user._id, 'lead-stage') : null;
    const populated = await lead.populate('assignedTo', 'name');
    return response.status(201).json({ lead: serializeLead(populated.toObject()), salesOrderCreated: Boolean(salesOrderResult?.created) });
  } catch (error) { return next(error); }
});

router.put('/:id', requireAuth, requireAnyPermission('leads.edit'), async (request, response, next) => {
  try {
    const lead = await Lead.findById(request.params.id);
    if (!lead) return response.status(404).json({ message: 'Lead not found.' });
    if (!canViewAll(request, 'leads') && lead.createdBy?.toString() !== request.user._id.toString()) return response.status(403).json({ message: 'You can only edit leads added by you.' });
    const { company, gstNumber, address1, address2, area, city, state, website, customerType, segment, companyPersons, leadSource, source, stage, status, priority, nextFollowUp, assignedTo } = request.body || {};
    const normalizedCompanyPersons = normalizeCompanyPersons(companyPersons);
    if (hasInvalidCompanyPersonEmail(normalizedCompanyPersons)) return response.status(400).json({ message: 'Enter a valid email address for each person.' });
    if (!normalizedCompanyPersons.length || normalizedCompanyPersons.some((person) => !person.number)) return response.status(400).json({ message: 'A phone number is required for each person.' });
    const previousStage = lead.stage || lead.status;
    const nextStage = stage || status || 'New';
    Object.assign(lead, { name: undefined, email: undefined, phone: undefined, company: company?.trim(), gstNumber: gstNumber === undefined ? lead.gstNumber : gstNumber || '', address1, address2, area, city, state, website, customerType, segment, companyPersons: normalizedCompanyPersons, leadSource: leadSource || source || '', source: leadSource || source || '', stage: nextStage, status: nextStage, priority: priority || 'Medium', nextFollowUp: nextFollowUp || undefined });
    if (isAdmin(request.user) && assignedTo) lead.assignedTo = assignedTo;
    await lead.save();
    const salesOrderResult = nextStage === 'Done' && previousStage !== 'Done'
      ? await createSalesOrderForLead(lead.toObject(), request.user._id, 'lead-stage')
      : null;
    const populated = await lead.populate('assignedTo', 'name');
    return response.json({ lead: serializeLead(populated.toObject()), salesOrderCreated: Boolean(salesOrderResult?.created) });
  } catch (error) { return next(error); }
});

router.delete('/:id', requireAuth, requireAnyPermission('leads.delete'), async (request, response, next) => {
  try {
    const lead = await Lead.findById(request.params.id);
    if (!lead) return response.status(404).json({ message: 'Lead not found.' });
    if (!canViewAll(request, 'leads') && lead.createdBy?.toString() !== request.user._id.toString()) return response.status(403).json({ message: 'You can only delete leads added by you.' });
    await lead.deleteOne();
    return response.json({ message: 'Lead deleted successfully.' });
  } catch (error) { return next(error); }
});

async function getAccessibleLead(request, id, module = 'leads') {
  const lead = await Lead.findById(id);
  if (!lead) return { error: 'Lead not found.', status: 404 };
  if (!canViewAll(request, module) && lead.createdBy?.toString() !== request.user._id.toString()) return { error: `You can only manage ${module} data added by you.`, status: 403 };
  return { lead };
}

function customerDetails(body) {
  return normalizeCompanyPersons([body || {}])[0] || null;
}

router.post('/:id/customers', requireAuth, requireAnyPermission('customers.create'), async (request, response, next) => {
  try {
    const result = await getAccessibleLead(request, request.params.id, 'customers');
    if (result.error) return response.status(result.status).json({ message: result.error });
    const customer = customerDetails(request.body);
    if (!customer) return response.status(400).json({ message: 'Enter at least one customer detail.' });
    if (hasInvalidCompanyPersonEmail([customer])) return response.status(400).json({ message: 'Enter a valid customer email address.' });
    result.lead.companyPersons.unshift(customer);
    await result.lead.save();
    const populated = await result.lead.populate('assignedTo', 'name');
    return response.status(201).json({ lead: serializeLead(populated.toObject()) });
  } catch (error) { return next(error); }
});

router.put('/:id/customers/:customerId', requireAuth, requireAnyPermission('customers.edit'), async (request, response, next) => {
  try {
    const result = await getAccessibleLead(request, request.params.id, 'customers');
    if (result.error) return response.status(result.status).json({ message: result.error });
    const customer = result.lead.companyPersons.id(request.params.customerId);
    if (!customer) return response.status(404).json({ message: 'Customer not found.' });
    const details = customerDetails(request.body);
    if (!details) return response.status(400).json({ message: 'Enter at least one customer detail.' });
    if (hasInvalidCompanyPersonEmail([details])) return response.status(400).json({ message: 'Enter a valid customer email address.' });
    Object.assign(customer, details);
    await result.lead.save();
    const populated = await result.lead.populate('assignedTo', 'name');
    return response.json({ lead: serializeLead(populated.toObject()) });
  } catch (error) { return next(error); }
});

router.delete('/:id/customers/:customerId', requireAuth, requireAnyPermission('customers.delete'), async (request, response, next) => {
  try {
    const result = await getAccessibleLead(request, request.params.id, 'customers');
    if (result.error) return response.status(result.status).json({ message: result.error });
    const customer = result.lead.companyPersons.id(request.params.customerId);
    if (!customer) return response.status(404).json({ message: 'Customer not found.' });
    customer.deleteOne();
    await result.lead.save();
    const populated = await result.lead.populate('assignedTo', 'name');
    return response.json({ lead: serializeLead(populated.toObject()) });
  } catch (error) { return next(error); }
});

router.post('/:id/followups', requireAuth, requireAnyPermission('leads.create'), async (request, response, next) => {
  try {
    const result = await getAccessibleLead(request, request.params.id);
    if (result.error) return response.status(result.status).json({ message: result.error });
    const { date, description, nextDate } = request.body || {};
    if (!date || !description?.trim()) return response.status(400).json({ message: 'Follow-up date and description are required.' });
    result.lead.followUps.unshift({ date, description: description.trim(), nextDate: nextDate || undefined });
    result.lead.nextFollowUp = nextDate || undefined;
    await result.lead.save();
    const populated = await result.lead.populate('assignedTo', 'name');
    return response.status(201).json({ lead: serializeLead(populated.toObject()) });
  } catch (error) { return next(error); }
});

router.put('/:id/followups/:followUpId', requireAuth, requireAnyPermission('leads.edit'), async (request, response, next) => {
  try {
    const result = await getAccessibleLead(request, request.params.id);
    if (result.error) return response.status(result.status).json({ message: result.error });
    const followUp = result.lead.followUps.id(request.params.followUpId);
    if (!followUp) return response.status(404).json({ message: 'Follow-up not found.' });
    const { date, description, nextDate } = request.body || {};
    if (!date || !description?.trim()) return response.status(400).json({ message: 'Follow-up date and description are required.' });
    followUp.date = date;
    followUp.description = description.trim();
    followUp.nextDate = nextDate || undefined;
    result.lead.nextFollowUp = nextDate || undefined;
    await result.lead.save();
    const populated = await result.lead.populate('assignedTo', 'name');
    return response.json({ lead: serializeLead(populated.toObject()) });
  } catch (error) { return next(error); }
});

router.delete('/:id/followups/:followUpId', requireAuth, requireAnyPermission('leads.delete'), async (request, response, next) => {
  try {
    const result = await getAccessibleLead(request, request.params.id);
    if (result.error) return response.status(result.status).json({ message: result.error });
    const followUp = result.lead.followUps.id(request.params.followUpId);
    if (!followUp) return response.status(404).json({ message: 'Follow-up not found.' });
    followUp.deleteOne();
    await result.lead.save();
    const populated = await result.lead.populate('assignedTo', 'name');
    return response.json({ lead: serializeLead(populated.toObject()) });
  } catch (error) { return next(error); }
});

router.post('/:id/followups/:followUpId/send-whatsapp', requireAuth, requireAnyPermission('leads.edit'), async (request, response, next) => {
  try {
    const result = await getAccessibleLead(request, request.params.id);
    if (result.error) return response.status(result.status).json({ message: result.error });
    if (!result.lead.whatsappIdentity) return response.status(400).json({ message: 'WhatsApp messaging is available only for leads received from WhatsApp.' });
    const followUp = result.lead.followUps.id(request.params.followUpId);
    if (!followUp) return response.status(404).json({ message: 'Follow-up not found.' });
    const body = String(request.body?.message || followUp.description || '').trim();
    if (!body) return response.status(400).json({ message: 'Follow-up message cannot be empty.' });
    const sent = await sendWhatsAppMessage(result.lead.whatsappIdentity, body);
    return response.json({ message: 'Follow-up message sent on WhatsApp.', messageId: sent.id });
  } catch (error) { return next(error); }
});

export default router;
