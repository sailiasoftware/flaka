'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const AWS = require('aws-sdk');

Object.assign(process.env, {
  MASTER_BUCKET: 'originals', MASTER_URL: 'https://originals.example.test',
  OPTIMIZED_BUCKET: 'variants', OPTIMIZED_URL: 'https://variants.example.test',
  DEFAULT_RESOLUTION: '1280x720', ALLOWED_RESOLUTIONS: '1280x720,2048x1366',
});

// Keep the Lambda's real request handling and codecs; only replace storage.
const originals = new Map();
const variants = new Map();
AWS.S3 = class {
  headObject({ Key }) {
    return { promise: async () => {
      if (!variants.has(Key)) throw new Error('Not found');
    } };
  }
  getObject({ Key }) {
    return { promise: async () => {
      if (!originals.has(Key)) throw new Error('Download failed');
      return { Body: originals.get(Key) };
    } };
  }
  putObject(object) {
    return { promise: async () => variants.set(object.Key, object) };
  }
};
const { handler } = require('../index');
const invoke = queryStringParameters => handler({ queryStringParameters, headers: { accept: 'image/webp' } });

test('cache misses and hits keep browser, Google, gallery and card encodings separate', async () => {
  const key = 'photos/Lake + boat.webp';
  originals.set(key, await sharp({
    create: { width: 600, height: 400, channels: 4, background: '#12345680' },
  }).webp().toBuffer());
  const card = { key, preset: 'booking-grid', width: '320' };
  const gallery = { key, preset: 'gallery', width: '320' };
  const cases = [
    [{ ...gallery, format: 'avif' }, `gallery/v1/avif/320w/${key}.avif`, 'avif', 320, 213],
    [{ ...gallery, format: 'webp' }, `gallery/v1/webp/320w/${key}.webp`, 'webp', 320, 213],
    [{ ...gallery, format: 'jpeg' }, `gallery/v1/jpeg/320w/${key}.jpg`, 'jpeg', 320, 213],
    [{ ...gallery, width: '2048', format: 'jpeg' }, `gallery/v1/jpeg/2048w/${key}.jpg`, 'jpeg', 600, 400],
    [{ key }, `1280x720/${key}`, 'webp', 600, 400],
    [{ key: `2048x1366/${key}`, format: 'jpeg', v: '1' }, `formats/v1/jpeg/2048x1366/${key}.jpg`, 'jpeg', 600, 400],
    [{ key, format: 'png' }, `formats/v1/png/1280x720/${key}.png`, 'png', 600, 400],
    [{ ...card, format: 'jpeg' }, `booking-grid/v1/jpeg/320w/${key}.jpg`, 'jpeg', 320, 204],
    [{ ...card, format: 'avif' }, `booking-grid/v1/avif/320w/${key}.avif`, 'avif', 320, 204],
    [{ ...card, format: 'webp' }, `booking-grid/v1/webp/320w/${key}.webp`, 'webp', 320, 204],
    [{ ...card, width: '160' }, `booking-grid/v1/webp/160w/${key}.webp`, 'webp', 160, 102],
  ];
  for (const [query, path, format, width, height] of cases) {
    const response = await invoke(query);
    assert.equal(response.statusCode, 301);
    assert.equal(response.headers.location, `https://variants.example.test/${path.replace(' + ', '%20%2B%20')}`);
    const file = variants.get(path);
    assert.equal(file.Bucket, 'variants');
    assert.equal(file.ContentType, `image/${format}`);
    const meta = await sharp(file.Body).metadata();
    assert.deepEqual([meta.width, meta.height], [width, height]);
    if (query.preset === 'gallery') assert.equal(meta.hasAlpha, format !== 'jpeg');
    if (format === 'avif') assert.equal(meta.compression, 'av1');
    else assert.equal(meta.format, format);
  }
  originals.delete(key);
  for (const [query, path] of cases) {
    const cached = await invoke(query);
    assert.equal(cached.statusCode, 301);
    assert.equal(cached.headers.location, `https://variants.example.test/${path.replace(' + ', '%20%2B%20')}`);
  }
});

test('failed downloads and invalid bytes never populate a cache or redirect constrained requests', async (t) => {
  t.mock.method(console, 'error', () => {});
  originals.set('invalid.png', Buffer.from('not a PNG'));
  const count = variants.size;
  for (const key of ['missing.jpg', 'invalid.png']) {
    for (const format of ['avif', 'webp', 'jpeg', 'png']) {
      const query = format === 'png' ? { key, format } : { key, preset: 'booking-grid', width: '640', format };
      const response = await invoke(query);
      assert.equal(response.statusCode, 500);
      assert.equal(response.headers.location, undefined);
    }
    assert.equal((await invoke({ key, preset: 'gallery', width: '2048', format: 'avif' })).statusCode, 500);
    assert.equal((await invoke({ key, format: 'jpeg' })).statusCode, 500);
    const ordinary = await invoke({ key });
    assert.equal(ordinary.statusCode, 301);
    assert.equal(ordinary.headers.location, `https://originals.example.test/${key}`);
  }
  assert.equal(variants.size, count);
});
