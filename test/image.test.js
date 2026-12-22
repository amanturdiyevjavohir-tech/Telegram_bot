import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { prepareImageForGemini } from '../src/image.js';

test('Sharp rasmlarini Gemini uchun PNGga o‘tkazadi', async () => {
  const jpegBuffer = await sharp({
    create: {
      width: 40,
      height: 40,
      channels: 3,
      background: '#ff0000'
    }
  }).jpeg().toBuffer();

  const prepared = await prepareImageForGemini(jpegBuffer);

  assert.equal(prepared.mimeType, 'image/png');
  assert.ok(prepared.buffer.length > 0);
  assert.equal(await sharp(prepared.buffer).metadata().then(metadata => metadata.format), 'png');
});
