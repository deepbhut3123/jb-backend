import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  quotation: { type: mongoose.Schema.Types.ObjectId, ref: 'Quotation', required: true },
  stage: { type: Number, required: true, min: 1, max: 3 },
  recipient: { type: String, trim: true },
  message: { type: String, trim: true },
  dueAt: { type: Date, required: true },
  status: { type: String, enum: ['pending', 'sending', 'sent', 'failed', 'skipped'], default: 'pending' },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  lockedAt: { type: Date },
  sentAt: { type: Date },
  messageId: { type: String },
  error: { type: String },
}, { timestamps: true });

schema.index({ quotation: 1, stage: 1 }, { unique: true });
schema.index({ status: 1, nextAttemptAt: 1 });

export default mongoose.model('FollowUpDelivery', schema);
