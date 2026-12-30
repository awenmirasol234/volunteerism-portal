import { mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import multer from 'multer';
import sharp from 'sharp';
import { PHOTO_LIMITS } from '../shared/constants.js';

export const TEMP_DIRECTORY = path.resolve('backend/storage/temp');
export const PHOTO_DIRECTORY = path.resolve('backend/storage/photos');

await mkdir(TEMP_DIRECTORY, { recursive: true });
await mkdir(PHOTO_DIRECTORY, { recursive: true });

const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

const storage = multer.diskStorage({
  destination: (_request, _file, callback) => callback(null, TEMP_DIRECTORY),
  filename: (_request, file, callback) => {
    callback(null, `${Date.now()}-${randomBytes(12).toString('hex')}${path.extname(file.originalname).toLowerCase()}`);
  },
});

export const uploadPhotos = multer({
  storage,
  limits: {
    fileSize: PHOTO_LIMITS.maxBytes,
    files: PHOTO_LIMITS.maxFiles,
  },
  fileFilter: (_request, file, callback) => {
    callback(null, allowedTypes.has(file.mimetype));
  },
});

async function validateSignature(filePath, mimeType) {
  const header = await readFile(filePath).then((buffer) => buffer.subarray(0, 12));
  const jpeg = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  const png = header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  const webp = header.toString('ascii', 0, 4) === 'RIFF'
    && header.toString('ascii', 8, 12) === 'WEBP';
  if ((mimeType === 'image/jpeg' && !jpeg)
    || (mimeType === 'image/png' && !png)
    || (mimeType === 'image/webp' && !webp)) {
    throw new Error('The uploaded file is not a valid image');
  }
}

export async function compressPhoto(file) {
  if (!allowedTypes.has(file.mimetype)) throw new Error('Only JPEG, PNG, and WebP photos are allowed');
  await validateSignature(file.path, file.mimetype);
  const storageName = `${randomBytes(16).toString('hex')}.webp`;
  const finalPath = path.join(PHOTO_DIRECTORY, storageName);
  await sharp(file.path)
    .rotate()
    .resize({
      width: PHOTO_LIMITS.maxDimension,
      height: PHOTO_LIMITS.maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: PHOTO_LIMITS.quality })
    .toFile(finalPath);
  const stat = await import('node:fs/promises').then(({ stat: getStat }) => getStat(finalPath));
  return {
    path: finalPath,
    storageName,
    originalName: path.basename(file.originalname).slice(0, 255),
    mimeType: 'image/webp',
    fileSize: stat.size,
  };
}

export async function removeFile(filePath) {
  if (!filePath) return;
  try {
    await unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
