import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

export async function createTempDirectory() {
  return mkdtemp(path.join(tmpdir(), 'scene-bot-'));
}

export async function removeTempDirectory(directory) {
  await rm(directory, { recursive: true, force: true });
}

export async function normalizeImage(inputBuffer, outputPath, width = 720, height = 1280) {
  await sharp(inputBuffer)
    .rotate()
    .resize(width, height, { fit: 'inside', withoutEnlargement: false })
    .jpeg({ quality: 82, mozjpeg: true, chromaSubsampling: '4:2:0' })
    .toFile(outputPath);
}

export function isSupportedImage(mimeType, fileName = '') {
  const supportedMimeTypes = new Set([
    'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif',
    'image/bmp', 'image/x-ms-bmp', 'image/tiff', 'image/avif',
    'image/heic', 'image/heif', 'image/svg+xml', 'application/octet-stream'
  ]);

  const supportedExtensions = /\.(jpe?g|png|webp|gif|bmp|tiff?|avif|heic|heif|svg)$/i;
  return supportedMimeTypes.has(mimeType?.toLowerCase()) || supportedExtensions.test(fileName);
}

export async function prepareImageForGemini(inputBuffer) {
  try {
    const image = sharp(inputBuffer, { failOn: 'warning' }).rotate();
    const metadata = await image.metadata();

    if (!metadata.format) {
      throw new Error('Fayl haqiqiy rasm formatida emas');
    }

    const pngBuffer = await image
      .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();

    return { buffer: pngBuffer, mimeType: 'image/png' };
  } catch (error) {
    throw new Error(`Rasmni o‘qib, Gemini formatiga o‘tkazib bo‘lmadi: ${error.message}`);
  }
}
