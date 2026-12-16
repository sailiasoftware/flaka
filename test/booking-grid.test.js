'use strict';

const { test } = require('node:test');
Object.assign(require('../legacy-presets.json'), require('../deployments/sailia/legacy-presets.json'));
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { optimize } = require('../image');
const { getTransformRequest } = require('../transform');

const request = (extra = {}) => getTransformRequest({
  preset: 'booking-grid', key: 'photos/Lake + boat.jpg', width: '640', ...extra,
});
const source = (width, height) => sharp({
  create: { width, height, channels: 3, background: '#227f9a' },
}).png().toBuffer();

test('card requests have separate versioned caches for every size, source and format', () => {
  const card = request();
  assert.deepEqual(card, {
    masterKey: 'photos/Lake + boat.jpg', width: 640, height: 408, format: 'webp', fit: 'cover', quality: 75,
    optimizedKey: 'booking-grid/v1/webp/640w/photos/Lake + boat.jpg.webp',
  });
  assert.deepEqual(request({ key: '1280x720/photos/Lake + boat.jpg' }), card);
  assert.notEqual(request({ format: 'jpeg' }).optimizedKey, card.optimizedKey);
  assert.notEqual(request({ width: '320' }).optimizedKey, card.optimizedKey);
  assert.notEqual(request({ key: 'photos/Lake + boat.png' }).optimizedKey, card.optimizedKey);
  assert.equal(getTransformRequest({ key: 'photo.jpg' }), null);
});

test('card validation bounds generated sizes and rejects invalid keys and formats', () => {
  for (const extra of [
    { preset: '' }, { preset: 'other' }, { width: '641' }, { width: '0' },
    { width: '100000' }, { width: '0640' }, { width: '640px' }, { width: '-320' },
    { format: 'gif' }, { format: 'png' }, { key: '' }, { key: null },
    { key: '../photo.jpg' }, { key: 'photos/../photo.jpg' }, { key: 'photos/animated.gif' },
  ]) assert.equal(request(extra), false, JSON.stringify(extra));
});

test('every variant has the exact advertised width and card proportions', async () => {
  const input = await source(1080, 685);
  for (const width of [160, 240, 320, 480, 640, 960, 1280, 1920]) {
    const card = request({ width: String(width) });
    const result = await optimize({ Body: input }, card.width, card.height, {}, card.format, card);
    const metadata = await sharp(result.buffer).metadata();
    assert.equal(result.contentType, 'image/webp');
    assert.deepEqual([metadata.width, metadata.height, metadata.format], [width, Math.round(width / 1.57), 'webp']);
  }
});

test('portrait and panoramic photos crop to the same card box', async () => {
  for (const [width, height] of [[400, 1200], [1600, 200]]) {
    const result = await optimize({ Body: await source(width, height) }, 320, 204, {}, 'webp', { fit: 'cover' });
    const metadata = await sharp(result.buffer).metadata();
    assert.deepEqual([metadata.width, metadata.height], [320, 204]);
  }
});

test('card JPEG fallback ignores WebP Accept and EXIF orientation precedes cropping', async () => {
  // The red left half should become the top half after a clockwise turn.
  const red = await sharp({ create: { width: 150, height: 100, channels: 3, background: 'red' } }).png().toBuffer();
  const input = await sharp(await source(300, 100)).composite([{ input: red, left: 0, top: 0 }])
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const result = await optimize({ Body: input }, 320, 204, { accept: 'image/webp' }, 'jpeg', { fit: 'cover', quality: 78 });
  const metadata = await sharp(result.buffer).metadata();
  assert.equal(result.contentType, 'image/jpeg');
  assert.deepEqual([metadata.width, metadata.height, metadata.format], [320, 204, 'jpeg']);
  assert.equal(metadata.orientation, undefined);
  const pixels = await sharp(result.buffer).raw().toBuffer();
  const redAt = (x, y) => pixels[(y * 320 + x) * 3];
  assert.ok(redAt(240, 50) > 220);
  assert.ok(redAt(80, 150) < 60);
});

test('card AVIF output has matching bytes and dimensions regardless of Accept', async () => {
  const card = request({ format: 'avif', width: '320' });
  assert.equal(card.optimizedKey, 'booking-grid/v1/avif/320w/photos/Lake + boat.jpg.avif');
  const result = await optimize({ Body: await source(640, 400) }, card.width, card.height, {}, card.format, card);
  const metadata = await sharp(result.buffer).metadata();
  assert.equal(result.contentType, 'image/avif');
  assert.deepEqual([metadata.width, metadata.height, metadata.compression], [320, 204, 'av1']);
});
