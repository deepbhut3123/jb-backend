import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import Product from '../models/Product.js';
import { requireAuth, requireAnyPermission, requirePermission } from '../middleware/auth.js';
import ProductPricingSettings from '../models/ProductPricingSettings.js';
import { calculateProductPricing } from '../utils/productPricing.js';

const router = Router();
const taxRates = [0, 5, 12, 18, 28];
const productColumnFields = {
  partCode: 'partCode', description: 'description', brand: 'brand', category: 'category',
  subCategory: 'subCategory', subSubCategory: 'subSubCategory', hsnCode: 'hsnCode',
  taxRate: 'taxRate', currency: 'currency', unit: 'unit', finalRate: 'mrp', image: 'image',
};
const productRoutesDirectory = path.dirname(fileURLToPath(import.meta.url));
const productImageDirectory = path.join(productRoutesDirectory, '..', '..', 'public', 'products');
const imageStorage = multer.diskStorage({
  destination: (_request, _file, callback) => {
    fs.mkdirSync(productImageDirectory, { recursive: true });
    callback(null, productImageDirectory);
  },
  filename: (_request, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `${crypto.randomUUID()}${extension}`);
  },
});
const uploadProductImage = multer({
  storage: imageStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_request, file, callback) => {
    if (file.mimetype.startsWith('image/')) return callback(null, true);
    return callback(new Error('Only image files are allowed.'));
  },
});

async function removeStoredProductImage(image) {
  if (!String(image || '').startsWith('/public/products/')) return;
  const filename = path.basename(image);
  const target = path.join(productImageDirectory, filename);
  if (path.dirname(target) !== productImageDirectory) return;
  try { await fs.promises.unlink(target); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function requireAdmin(request, response, next) {
  if (![1, 3].includes(request.user.role)) return response.status(403).json({ message: 'Only administrators can manage Product Master.' });
  return next();
}

function normalizeProduct(body = {}, imageFile) {
  const currency = ['USD', 'INR'].includes(String(body.currency || '').toUpperCase())
    ? String(body.currency).toUpperCase()
    : Number(body.dollarAmount) > 0 ? 'USD' : 'INR';
  const rawAmount = currency === 'USD' ? body.dollarAmount : (body.priceAmount ?? body.mrp);
  const hasAmount = rawAmount !== '' && rawAmount != null;
  const amount = hasAmount ? Number(rawAmount) : 0;
  const dollarRate = body.dollarRate === '' || body.dollarRate == null ? 1 : Number(body.dollarRate);
  const marginPercent = currency === 'USD' && body.marginPercent !== '' && body.marginPercent != null ? Number(body.marginPercent) : 0;
  const priceMultiplier = body.priceMultiplier === '' || body.priceMultiplier == null ? 1 : Number(body.priceMultiplier);
  const pricing = calculateProductPricing({ currency, priceAmount: amount, dollarRate, marginPercent, priceMultiplier });
  return {
    name: String(body.name || body.description || '').trim(),
    partCode: String(body.partCode || body.code || '').trim().toUpperCase(),
    code: String(body.partCode || body.code || '').trim().toUpperCase(),
    description: String(body.description || '').trim(),
    brand: String(body.brand || '').trim(),
    category: String(body.category || '').trim(),
    subCategory: String(body.subCategory || '').trim(),
    subSubCategory: String(body.subSubCategory || '').trim(),
    image: imageFile ? `/public/products/${imageFile.filename}` : String(body.image || '').trim(),
    taxRate: body.taxRate === '' || body.taxRate == null ? Number.NaN : Number(body.taxRate),
    hsnCode: String(body.hsnCode || '').trim(),
    unit: String(body.unit || 'Nos.').trim(),
    currency,
    // Keep the legacy MRP field synchronized so older tables and integrations use the finalized rate.
    mrp: pricing.finalRate,
    ...pricing,
    isActive: body.isActive !== false,
  };
}

function validateProduct(product) {
  if (!product.partCode || !product.description || !product.category) return 'Part code, description, and category are required.';
  if (!['USD', 'INR'].includes(product.currency)) return 'Please select USD or INR as the product currency.';
  if (!['Nos.', 'Mtr'].includes(product.unit)) return 'Please select Nos. or Mtr as the product unit.';
  if (!Number.isFinite(product.mrp) || product.mrp < 0) return 'Price must be a valid non-negative number.';
  if (![product.dollarAmount, product.convertedAmount, product.finalRate, product.dollarRate, product.marginPercent, product.priceMultiplier].every((number) => Number.isFinite(number) && number >= 0)) return 'Pricing values must be valid non-negative numbers.';
  if (!taxRates.includes(product.taxRate)) return 'Please select a valid GST rate.';
  return null;
}

router.use(requireAuth);

router.get('/filter-options', requireAnyPermission('products.view', 'quotations.view'), async (_request, response, next) => {
  try {
    const entries = await Promise.all(Object.entries(productColumnFields).map(async ([key, field]) => {
      if (key === 'image') return [key, ['Yes', 'No']];
      const values = await Product.distinct(field);
      return [key, values.filter((value) => value !== null && value !== undefined && value !== '').map(String).sort((first, second) => first.localeCompare(second, undefined, { numeric: true, sensitivity: 'base' }))];
    }));
    return response.json({ options: Object.fromEntries(entries) });
  } catch (error) { return next(error); }
});

router.get('/', requireAnyPermission('products.view', 'quotations.view', 'salesOrders.view'), async (request, response, next) => {
  try {
    const page = Math.max(Number.parseInt(request.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(Number.parseInt(request.query.limit, 10) || 10, 1), 1000);
    const filter = {};
    if (request.query.ids !== undefined || request.query.codes !== undefined) {
      const ids = String(request.query.ids || '').split(',').map((value) => value.trim()).filter((value) => /^[a-f\d]{24}$/i.test(value)).slice(0, 100);
      const codes = String(request.query.codes || '').split(',').map((value) => value.trim().toUpperCase()).filter(Boolean).slice(0, 100);
      const matches = [
        ...(ids.length ? [{ _id: { $in: ids } }] : []),
        ...(codes.length ? [{ partCode: { $in: codes } }, { code: { $in: codes } }] : []),
      ];
      if (!matches.length) return response.json({ products: [], pagination: { page: 1, limit, total: 0, totalPages: 1 } });
      filter.$and = [{ $or: matches }];
    }
    if (request.query.status === 'active') filter.isActive = true;
    if (request.query.status === 'inactive') filter.isActive = false;
    Object.entries(productColumnFields).forEach(([key, field]) => {
      const value = request.query[`filter_${key}`];
      if (value === undefined || value === '') return;
      if (key === 'image') filter.image = value === 'Yes' ? { $nin: ['', null] } : { $in: ['', null] };
      else filter[field] = value;
    });
    if (request.query.search?.trim()) { const query = request.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); filter.$or = [{ partCode: { $regex: query, $options: 'i' } }, { code: { $regex: query, $options: 'i' } }, { description: { $regex: query, $options: 'i' } }, { name: { $regex: query, $options: 'i' } }, { brand: { $regex: query, $options: 'i' } }, { category: { $regex: query, $options: 'i' } }, { subCategory: { $regex: query, $options: 'i' } }, { subSubCategory: { $regex: query, $options: 'i' } }, { hsnCode: { $regex: query, $options: 'i' } }]; }
    const requestedSort = productColumnFields[request.query.sortBy] || 'createdAt';
    const sortOrder = request.query.sortOrder === 'desc' ? -1 : 1;
    const sort = request.query.sortBy ? { [requestedSort]: sortOrder, _id: 1 } : { createdAt: -1 };
    const [total, products] = await Promise.all([Product.countDocuments(filter), Product.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean()]);
    return response.json({ products, pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) } });
  } catch (error) { return next(error); }
});

router.post('/', requirePermission('products.create'), uploadProductImage.single('image'), async (request, response, next) => {
  try {
    const settings = await ProductPricingSettings.findOne({ key: 'product-pricing' }).lean();
    const productData = normalizeProduct({ ...(settings || {}), ...request.body, dollarRate: request.body.dollarRate ?? settings?.dollarRate, marginPercent: request.body.marginPercent ?? 0, priceMultiplier: request.body.priceMultiplier ?? settings?.multiplier }, request.file);
    const validationError = validateProduct(productData);
    if (validationError) return response.status(400).json({ message: validationError });
    if (await Product.exists({ $or: [{ partCode: productData.partCode }, { code: productData.partCode }] })) return response.status(409).json({ message: 'A product with this part code already exists.' });
    const product = await Product.create({ ...productData, createdBy: request.user._id });
    return response.status(201).json({ product });
  } catch (error) { return next(error); }
});

router.put('/:id', requirePermission('products.edit'), uploadProductImage.single('image'), async (request, response, next) => {
  try {
    const existingProduct = await Product.findById(request.params.id).lean();
    if (!existingProduct) return response.status(404).json({ message: 'Product not found.' });
    const settings = await ProductPricingSettings.findOne({ key: 'product-pricing' }).lean();
    const productData = normalizeProduct({ ...existingProduct, ...(settings || {}), ...request.body, dollarRate: request.body.dollarRate ?? existingProduct.dollarRate ?? settings?.dollarRate, marginPercent: request.body.marginPercent ?? existingProduct.marginPercent ?? 0, priceMultiplier: request.body.priceMultiplier ?? existingProduct.priceMultiplier ?? settings?.multiplier }, request.file);
    const validationError = validateProduct(productData);
    if (validationError) return response.status(400).json({ message: validationError });
    if (await Product.exists({ $or: [{ partCode: productData.partCode }, { code: productData.partCode }], _id: { $ne: request.params.id } })) return response.status(409).json({ message: 'A product with this part code already exists.' });
    const product = await Product.findByIdAndUpdate(request.params.id, productData, { new: true, runValidators: true });
    if (existingProduct.image && existingProduct.image !== product.image) await removeStoredProductImage(existingProduct.image);
    return response.json({ product });
  } catch (error) { return next(error); }
});

router.delete('/:id', requirePermission('products.delete'), async (request, response, next) => {
  try {
    const product = await Product.findByIdAndDelete(request.params.id);
    if (!product) return response.status(404).json({ message: 'Product not found.' });
    await removeStoredProductImage(product.image);
    return response.json({ message: 'Product deleted successfully.' });
  } catch (error) { return next(error); }
});

export default router;
