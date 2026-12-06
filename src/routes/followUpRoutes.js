import { Router } from 'express';
import FollowUpSettings from '../models/FollowUpSettings.js';
import FollowUpDelivery from '../models/FollowUpDelivery.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { getWhatsAppState } from '../services/whatsapp.js';
import { runFollowUpBatch } from '../services/followUps.js';

const router = Router();
router.use(requireAuth);

router.get('/', requirePermission('followups.view'), async (_request, response, next) => {
  try {
    const settings = await FollowUpSettings.findById('company').lean() || new FollowUpSettings().toObject();
    const [deliveries, counts] = await Promise.all([
      FollowUpDelivery.find().sort({ updatedAt: -1 }).limit(100).populate('quotation', 'company phone quotationDate status').lean(),
      FollowUpDelivery.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    return response.json({ settings, deliveries, counts: Object.fromEntries(counts.map((item) => [item._id, item.count])), connection: getWhatsAppState() });
  } catch (error) { return next(error); }
});

router.put('/', requirePermission('followups.edit'), async (request, response, next) => {
  try {
    const enabled = request.body?.enabled === true;
    const stages = request.body?.stages;
    if (!Array.isArray(stages) || stages.length !== 3) return response.status(400).json({ message: 'Configure all three follow-up stages.' });
    const cleaned = stages.map((stage) => ({
      enabled: stage?.enabled === true,
      daysAfter: Number(stage?.daysAfter),
      time: String(stage?.time || ''),
      message: String(stage?.message || '').trim(),
    }));
    if (cleaned.some((stage) => !Number.isInteger(stage.daysAfter) || stage.daysAfter < 0 || stage.daysAfter > 365 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(stage.time) || stage.message.length > 2000 || (stage.enabled && !stage.message))) {
      return response.status(400).json({ message: 'Each enabled follow-up needs a valid day, time, and message (up to 2,000 characters).' });
    }
    const scheduledMinutes = cleaned.map((stage) => stage.daysAfter * 1440 + Number(stage.time.slice(0, 2)) * 60 + Number(stage.time.slice(3)));
    if (scheduledMinutes.some((value, index) => index > 0 && value <= scheduledMinutes[index - 1])) return response.status(400).json({ message: 'Set the second and third follow-ups after the previous stage.' });
    const current = await FollowUpSettings.findById('company').lean();
    const activeFrom = enabled ? (current?.enabled && current.activeFrom ? current.activeFrom : new Date()) : current?.activeFrom || null;
    const settings = await FollowUpSettings.findByIdAndUpdate('company', {
      $set: { enabled, stages: cleaned, activeFrom, updatedBy: request.user._id },
    }, { upsert: true, new: true, runValidators: true });
    if (enabled && !current?.enabled) await FollowUpDelivery.updateMany({ createdAt: { $lt: activeFrom }, status: { $in: ['pending', 'failed', 'sending'] } }, { $set: { status: 'skipped', error: 'Automation was restarted.' } });
    return response.json({ settings });
  } catch (error) { return next(error); }
});

router.post('/run', requirePermission('followups.edit'), async (_request, response, next) => {
  try {
    await runFollowUpBatch();
    return response.json({ message: 'Due follow-ups checked.' });
  } catch (error) { return next(error); }
});

export default router;
