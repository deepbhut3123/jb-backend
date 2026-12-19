import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backendDirectory = fileURLToPath(new URL('../../', import.meta.url));

export const productImageDirectory = path.resolve(
  backendDirectory,
  process.env.PRODUCT_IMAGE_DIRECTORY || 'public/products',
);
