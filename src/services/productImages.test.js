import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import sharp from 'sharp';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jb-product-images-'));
process.env.PRODUCT_IMAGE_DIRECTORY = directory;
const { storeProductImage } = await import('./productImages.js');

after(async () => { await fs.rm(directory, { recursive: true, force: true }); });

test('stores a large upload as a smaller, resized image', async () => {
  const source = await sharp(randomBytes(2400 * 1800 * 3), {
    raw: { width: 2400, height: 1800, channels: 3 },
  }).png().toBuffer();

  const imagePath = await storeProductImage({ buffer: source });
  const saved = await fs.readFile(path.join(directory, path.basename(imagePath)));
  const metadata = await sharp(saved).metadata();

  assert.match(imagePath, /^\/public\/products\/[a-f\d-]+\.webp$/);
  assert.ok(saved.length < source.length);
  assert.ok(metadata.width <= 1600 && metadata.height <= 1600);
});

test('never stores more bytes than the uploaded image', async () => {
  const source = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ffffff' } }).png().toBuffer();
  const imagePath = await storeProductImage({ buffer: source });
  const saved = await fs.readFile(path.join(directory, path.basename(imagePath)));

  assert.ok(saved.length <= source.length);
});

test('rejects files that are not valid images', async () => {
  await assert.rejects(storeProductImage({ buffer: Buffer.from('not an image') }), /Invalid product image/);
});
