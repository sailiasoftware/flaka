'use strict';

const { test } = require('node:test');
Object.assign(require('../legacy-presets.json'), require('../deployments/sailia/legacy-presets.json'));
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { optimize } = require('../image');
const { getTransformRequest } = require('../transform');

const request = width => getTransformRequest({ key: 'photo.jpg', preset: 'gallery', width, format: 'webp' });

test('gallery dimensions stay bounded and independent of card sizes', () => {
  for (const width of [32, 50, 64, 80, 100, 150, 320, 480, 640, 800, 960, 1280, 1600, 2048]) {
    const variant = request(String(width));
    assert.equal(variant.width, width);
    assert.ok(variant.height <= 2048);
  }
  for (const width of ['160', '20000', '050', '50px', 640]) assert.equal(request(width), false);
});

test('EXIF rotation precedes uncropped gallery resizing, including tall and panoramic images', async () => {
  for (const [orientation, width, height] of [[1, 320, 80], [6, 160, 640]]) {
    const Body = await sharp({ create: { width: 1600, height: 400, channels: 3, background: 'red' } })
      .withMetadata({ orientation }).jpeg().toBuffer();
    const image = request('320');
    const result = await optimize({ Body }, image.width, image.height, {}, image.format, image);
    const meta = await sharp(result.buffer).metadata();
    assert.deepEqual([meta.width, meta.height, meta.orientation], [width, height, undefined]);
  }
});
