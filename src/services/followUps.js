import FollowUpSettings from '../models/FollowUpSettings.js';
import FollowUpDelivery from '../models/FollowUpDelivery.js';
import Quotation from '../models/Quotation.js';
import { getWhatsAppState, sendWhatsAppMessage } from './whatsapp.js';

const indiaDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
let timer;
let running = false;

export function followUpDueAt(sentAt, daysAfter, time) {
  const parts = Object.fromEntries(indiaDate.formatToParts(new Date(sentAt)).map((part) => [part.type, part.value]));
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + Number(daysAfter), hours - 5, minutes - 30));
}

export function followUpRecipient(phone) {
  const raw = String(phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (/^\d{10}$/.test(digits)) return `91${digits}@c.us`;
  if (/^\d{11,15}$/.test(digits) && (raw.startsWith('+') || /^91\d{10}$/.test(digits))) return `${digits}@c.us`;
  return '';
}

export function followUpMessage(template, quotation) {
  const number = quotation.serialNumber
    ? `JB/QTN/${quotation.quotationYear || new Date(quotation.quotationDate).getFullYear()}/${quotation.serialNumber}/${quotation.creatorInitial || 'J'}${quotation.revisionNumber ? `/R${quotation.revisionNumber}` : ''}`
    : '';
  const values = { company: quotation.company || 'Customer', contact: quotation.contactName || quotation.customerName || 'Customer', quotationNumber: number };
  return String(template || '').replace(/\{(company|contact|quotationNumber)\}/g, (_, key) => values[key]).trim();
}

async function scheduleDue(settings, now) {
  const candidates = await Quotation.find({ status: 'Sent', sentAt: { $gte: settings.activeFrom } }).select('_id revisionRoot revisedFrom').lean();
  if (!candidates.length) return;
  const roots = [...new Set(candidates.map((quote) => String(quote.revisionRoot || quote.revisedFrom || quote._id)))];
  const quotations = await Quotation.find({ $or: [{ _id: { $in: roots } }, { revisionRoot: { $in: roots } }] })
    .select('status sentAt phone company contactName customerName quotationDate quotationYear serialNumber creatorInitial revisionNumber revisionRoot revisedFrom')
    .lean();
  const latestByRoot = new Map();
  for (const quote of quotations) {
    const root = String(quote.revisionRoot || quote.revisedFrom || quote._id);
    const current = latestByRoot.get(root);
    if (!current || (quote.revisionNumber || 0) > (current.revisionNumber || 0)) latestByRoot.set(root, quote);
  }
  for (const quote of latestByRoot.values()) {
    if (quote.status !== 'Sent' || !quote.sentAt || quote.sentAt < settings.activeFrom) continue;
    for (let index = 0; index < 3; index += 1) {
      const stage = settings.stages[index];
      if (!stage?.enabled) continue;
      const dueAt = followUpDueAt(quote.sentAt, stage.daysAfter, stage.time);
      try {
        await FollowUpDelivery.updateOne({ quotation: quote._id, stage: index + 1 }, {
          $setOnInsert: { quotation: quote._id, stage: index + 1, dueAt, recipient: followUpRecipient(quote.phone), message: followUpMessage(stage.message, quote), nextAttemptAt: now },
        }, { upsert: true });
      } catch (error) { if (error.code !== 11000) throw error; }
      await FollowUpDelivery.updateOne({ quotation: quote._id, stage: index + 1, status: { $in: ['pending', 'failed'] } }, {
        $set: { dueAt, recipient: followUpRecipient(quote.phone), message: followUpMessage(stage.message, quote) },
      });
    }
  }
}

export async function runFollowUpBatch() {
  if (running) return;
  running = true;
  try {
    const settings = await FollowUpSettings.findById('company').lean();
    if (!settings?.enabled || !settings.activeFrom) return;
    const now = new Date();
    await scheduleDue(settings, now);
    if (getWhatsAppState().status !== 'connected') return;
    const enabledStages = settings.stages.map((stage, index) => stage.enabled ? index + 1 : null).filter(Boolean);
    for (let index = 0; index < 10; index += 1) {
      const claimTime = new Date();
      const delivery = await FollowUpDelivery.findOneAndUpdate({
        attempts: { $lt: 3 },
        createdAt: { $gte: settings.activeFrom },
        stage: { $in: enabledStages },
        dueAt: { $lte: claimTime },
        $or: [
          { status: { $in: ['pending', 'failed'] }, nextAttemptAt: { $lte: claimTime } },
          { status: 'sending', lockedAt: { $lte: new Date(claimTime.getTime() - 10 * 60_000) } },
        ],
      }, { $set: { status: 'sending', lockedAt: claimTime }, $inc: { attempts: 1 } }, { sort: { dueAt: 1, _id: 1 }, new: true });
      if (!delivery) break;
      const quotation = await Quotation.findById(delivery.quotation).select('status phone revisionRoot revisionNumber').lean();
      const superseded = quotation && await Quotation.exists({ revisionRoot: quotation.revisionRoot || quotation._id, revisionNumber: { $gt: quotation.revisionNumber || 0 } });
      if (!quotation || quotation.status !== 'Sent' || superseded) {
        await FollowUpDelivery.updateOne({ _id: delivery._id }, { $set: { status: 'skipped', error: 'Quotation is no longer sent.' }, $unset: { lockedAt: 1 } });
        continue;
      }
      if (!delivery.recipient) {
        await FollowUpDelivery.updateOne({ _id: delivery._id }, { $set: { status: 'skipped', error: 'Quotation has no valid WhatsApp phone number.' }, $unset: { lockedAt: 1 } });
        continue;
      }
      try {
        const sent = await sendWhatsAppMessage(delivery.recipient, delivery.message);
        await FollowUpDelivery.updateOne({ _id: delivery._id }, { $set: { status: 'sent', sentAt: new Date(), messageId: sent.id || '', error: '' }, $unset: { lockedAt: 1 } });
      } catch (error) {
        await FollowUpDelivery.updateOne({ _id: delivery._id }, { $set: { status: 'failed', error: String(error.message || error).slice(0, 500), nextAttemptAt: new Date(Date.now() + 15 * 60_000) }, $unset: { lockedAt: 1 } });
        if (getWhatsAppState().status !== 'connected') break;
      }
      if (index < 9) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  } finally { running = false; }
}

export async function startFollowUpScheduler() {
  if (timer) return;
  await Promise.all([FollowUpSettings.init(), FollowUpDelivery.init()]);
  const tick = () => runFollowUpBatch().catch((error) => console.error('Follow-up batch failed:', error));
  tick();
  timer = setInterval(tick, 60_000);
  timer.unref();
}

export function stopFollowUpScheduler() { if (timer) clearInterval(timer); timer = undefined; }
