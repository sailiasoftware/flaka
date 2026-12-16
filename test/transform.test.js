'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.ALLOWED_TRANSFORM_SIZES = '512x512, 640x480';
process.env.ALLOWED_RESOLUTIONS = '1280x720';
const { getTransformRequest } = require('../transform');

test('an independent installation serves only its configured boxes and has no presets', () => {
  const query = { key: 'photo.jpg', width: '512', height: '512', fit: 'cover', format: 'avif' };
  assert.equal(getTransformRequest(query).optimizedKey, 'transforms/v1/512x512/cover/avif/50/photo.jpg.avif');
  assert.equal(getTransformRequest({ ...query, width: '640', height: '480' }).width, 640);
  assert.equal(getTransformRequest({ ...query, width: '1280', height: '720' }), false);
  assert.equal(getTransformRequest({ ...query, width: '640', height: '408' }), false);
  assert.equal(getTransformRequest({ key: 'photo.jpg', preset: 'gallery', width: '320' }), false);
});
