'use strict';

const { test } = require('node:test');
Object.assign(require('../legacy-presets.json'), require('../deployments/sailia/legacy-presets.json'));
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

test('configured boxes support both fits, distinct qualities and lossless output', async () => {
  const key = 'example.png';
  originals.set(key, await sharp({
    create: { width: 400, height: 100, channels: 4, background: '#11223380' },
  }).png().toBuffer());
  const query = { key, width: '1280', height: '720', fit: 'contain', format: 'jpeg' };
  for (const [options, variant, dimensions] of [
    [{}, 'contain/jpeg/90', [400, 100]],
    [{ quality: '85' }, 'contain/jpeg/85', [400, 100]],
    [{ fit: 'cover', quality: '85' }, 'cover/jpeg/85', [1280, 720]],
    [{ format: 'png' }, 'contain/png/lossless', [400, 100]],
    [{ format: 'webp', quality: '65' }, 'contain/webp/65', [400, 100]],
    [{ format: 'avif', quality: '60' }, 'contain/avif/60', [400, 100]],
  ]) {
    const result = await invoke({ ...query, ...options });
    const format = options.format || 'jpeg';
    const path = `transforms/v1/1280x720/${variant}/${key}.${format === 'jpeg' ? 'jpg' : format}`;
    assert.equal(result.headers.location, `https://variants.example.test/${path}`);
    const file = variants.get(path);
    assert.equal(file.ContentType, `image/${format}`);
    const meta = await sharp(file.Body).metadata();
    assert.deepEqual([meta.width, meta.height], dimensions);
    assert.equal(meta.hasAlpha, format !== 'jpeg');
  }
  assert.notDeepEqual(variants.get(`transforms/v1/1280x720/contain/jpeg/85/${key}.jpg`).Body,
    variants.get(`transforms/v1/1280x720/contain/jpeg/90/${key}.jpg`).Body);
  originals.delete(key);
  assert.equal((await invoke({ ...query, quality: '90' })).body, 'Image already optimized');
});

test('invalid or mixed transforms cannot fall through to a cached browser image', async () => {
  const query = { key: 'example.png', width: '1280', height: '720', fit: 'cover', format: 'avif' };
  for (const change of [
    { width: '01280' }, { width: 1280 }, { height: '721' }, { height: undefined }, { width: '99999' },
    { quality: '050' }, { quality: '75' }, { quality: 50 }, { format: 'png', quality: '50' },
    { fit: 'inside' }, { fit: undefined }, { format: undefined }, { format: '__proto__' },
    { preset: 'booking-grid' }, { key: '../lake.jpg' }, { key: 'a.svg' },
  ]) assert.equal((await invoke({ ...query, ...change })).statusCode, 400, JSON.stringify(change));
});

test('equivalent transforms reuse old cache entries, but different fit or quality cannot', async () => {
  const key = 'warm.jpg';
  originals.set(key, await sharp({ create: { width: 54, height: 43, channels: 3, background: 'red' } }).jpeg().toBuffer());
  for (const [preset, fit, height, quality] of [['gallery', 'contain', '640', '90'], ['booking-grid', 'cover', '204', '78']]) {
    const base = { key, width: '320', format: 'jpeg' };
    const old = await invoke({ ...base, preset });
    const query = { ...base, height, fit, quality };
    const current = await invoke(query);
    assert.equal(current.body, 'Image already optimized');
    assert.equal(current.headers.location, old.headers.location);
    for (const change of [{ quality: '85' }, { fit: fit === 'cover' ? 'contain' : 'cover' }]) {
      const fresh = await invoke({ ...query, ...change });
      assert.equal(fresh.statusCode, 301);
      assert.notEqual(fresh.headers.location, old.headers.location);
    }
  }
});
