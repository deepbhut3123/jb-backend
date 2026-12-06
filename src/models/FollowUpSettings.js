import mongoose from 'mongoose';

const stageSchema = new mongoose.Schema({
  enabled: { type: Boolean, default: false },
  daysAfter: { type: Number, min: 0, max: 365, default: 1 },
  time: { type: String, default: '10:00' },
  message: { type: String, trim: true, maxlength: 2000, default: '' },
}, { _id: false });

const schema = new mongoose.Schema({
  _id: { type: String, default: 'company' },
  enabled: { type: Boolean, default: false },
  activeFrom: { type: Date, default: null },
  stages: { type: [stageSchema], default: () => [1, 3, 7].map((daysAfter) => ({ daysAfter, time: '10:00' })) },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

export default mongoose.model('FollowUpSettings', schema);
