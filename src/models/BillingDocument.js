import mongoose from 'mongoose';

const itemSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  productName: { type: String, required: true, trim: true, maxlength: 160 },
  productCode: { type: String, trim: true, maxlength: 40, default: '' },
  description: { type: String, trim: true, maxlength: 1000, default: '' },
  unit: { type: String, trim: true, maxlength: 30, default: '' },
  quantity: { type: Number, required: true, min: 0.01 },
  unitPrice: { type: Number, required: true, min: 0 },
  taxRate: { type: Number, min: 0, max: 100, default: 18 },
  lineSubtotal: { type: Number, min: 0 },
  discountPercent: { type: Number, min: 0, max: 100, default: 0 },
  discountAmount: { type: Number, min: 0, default: 0 },
  lineTotal: { type: Number, required: true, min: 0 },
}, { _id: false });

const billingDocumentSchema = new mongoose.Schema({
  kind: { type: String, enum: ['invoice', 'proforma'], required: true },
  customerLeadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null },
  contactPersonId: { type: mongoose.Schema.Types.ObjectId, default: null },
  company: { type: String, required: true, trim: true, maxlength: 120 },
  contactName: { type: String, trim: true, maxlength: 120, default: '' },
  email: { type: String, trim: true, lowercase: true, maxlength: 160, default: '' },
  phone: { type: String, trim: true, maxlength: 30, default: '' },
  address: { type: String, trim: true, maxlength: 500, default: '' },
  items: { type: [itemSchema], validate: [(items) => items.length > 0 && items.length <= 100, 'Add between 1 and 100 products.'] },
  subtotal: { type: Number, min: 0, default: 0 },
  freightPacking: { type: Number, min: 0, default: 0 },
  generalDiscountPercent: { type: Number, min: 0, max: 100, default: 0 },
  generalDiscountAmount: { type: Number, min: 0, default: 0 },
  taxAmount: { type: Number, min: 0 },
  amount: { type: Number, min: 0, default: 0 },
  orderDate: { type: Date, default: Date.now },
  status: { type: String, enum: ['Pending', 'Processing', 'Completed', 'Cancelled'], default: 'Pending' },
  sentAt: { type: Date, default: null },
  notes: { type: String, trim: true, maxlength: 3000, default: '' },
  source: { type: String, default: 'manual' },
  sourceDocumentType: { type: String, enum: ['quotation', 'salesOrder', 'proforma'], default: null },
  sourceDocumentId: { type: mongoose.Schema.Types.ObjectId, default: null },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

billingDocumentSchema.index({ kind: 1, orderDate: -1, createdAt: -1 });
billingDocumentSchema.index({ kind: 1, createdBy: 1, orderDate: -1 });
billingDocumentSchema.index({ kind: 1, sourceDocumentType: 1, sourceDocumentId: 1 }, { unique: true, partialFilterExpression: { sourceDocumentId: { $type: 'objectId' } } });

export default mongoose.model('BillingDocument', billingDocumentSchema);
