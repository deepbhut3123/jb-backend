import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { productImageDirectory } from '../config/productImageStorage.js';

const maxPixels = 50_000_000;
const extensions = { jpeg: '.jpg', png: '.png', webp: '.webp', gif: '.gif' };

export async function storeProductImage(file) {
  let metadata;
  try {
    metadata = await sharp(file.buffer, { animated: true, limitInputPixels: maxPixels }).metadata();
  } catch {
    throw new Error('Invalid product image. Please choose a PNG, JPG, WEBP, or GIF file.');
  }
  if (!extensions[metadata.format] || !metadata.width || !metadata.height ||
      metadata.width * metadata.height * (metadata.pages || 1) > maxPixels) {
    throw new Error('Invalid product image. Please choose a PNG, JPG, WEBP, or GIF file under 50 megapixels.');
  }

  let compressed;
  try {
    compressed = await sharp(file.buffer, { animated: true, limitInputPixels: maxPixels })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80, effort: 4 })
      .toBuffer();
  } catch {
    throw new Error('Could not process the product image. Please try another file.');
  }

  const useCompressed = compressed.length < file.buffer.length;
  const filename = `${crypto.randomUUID()}${useCompressed ? '.webp' : extensions[metadata.format]}`;
  await fs.mkdir(productImageDirectory, { recursive: true });
  await fs.writeFile(path.join(productImageDirectory, filename), useCompressed ? compressed : file.buffer, { flag: 'wx' });
  return `/public/products/${filename}`;
}
