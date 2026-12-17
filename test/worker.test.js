'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const cards = require('../deployments/sailia/legacy-presets.json')['booking-grid'];
let worker;
before(async () => { worker = (await import('../deployments/sailia/worker/index.mjs')).default; });

const origin = 'https://images.sailia.com';
const preview = 'https://flaka-image-cache-preview.georgelewis.workers.dev';
const bucket = 'https://sailiabucket-optimized-images.s3.eu-west-2.amazonaws.com';
const key = 'bookingGridFolderImages/Lake + boat.jpg';
const url = `${origin}/image-optimizer?key=${encodeURIComponent(key)}&width=640&height=408&fit=cover&quality=50&format=avif`;
const location = `${bucket}/booking-grid/v1/avif/640w/bookingGridFolderImages/Lake%20%2B%20boat.jpg.avif`;
const redirect = (target = location, headers = {}) => new Response(null, { status: 301, headers: { location: target, ...headers } });

function setup(t, responses) {
  const entries = new Map();
  const pending = [];
  const cache = {
    async match(id) { return entries.get(id)?.clone(); },
    async put(id, value) { entries.set(id, value); },
  };
  global.caches = { open: async () => cache };
  const calls = [];
  t.mock.method(global, 'fetch', async (...args) => {
    calls.push(args);
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });
  async function run(input = url, init) {
    const result = await worker.fetch(new Request(input, init), {}, { passThroughOnException() {}, waitUntil: p => pending.push(p) });
    await Promise.all(pending);
    return result;
  }
  return { run, cache, entries, calls };
}

test('all card sizes and formats retain distinct bytes, without another origin call on hits', async t => {
  const responses = [];
  const { run, calls } = setup(t, responses);
  for (const [width, height] of Object.entries(cards.heights)) {
    for (const [format, quality] of Object.entries(cards.quality)) {
      const id = `${width}/${format}`;
      const input = url.replace('width=640&height=408', `width=${width}&height=${height}`).replace('50&format=avif', `${quality}&format=${format}`);
      const target = location.replace('avif/640w', `${format}/${width}w`).replace(/avif$/, format === 'jpeg' ? 'jpg' : format);
      responses.push(redirect(target), new Response(id, { headers: { 'content-type': `image/${format}` } }));
      const count = calls.length;
      for (const status of ['MISS', 'HIT']) {
        const result = await run(input, { headers: { referer: 'https://example.test/' } });
        assert.equal(result.headers.get('x-flaka-cache'), status);
        assert.equal(await result.text(), id);
      }
      assert.deepEqual(calls.slice(count), [input, target].map(address => [address, { redirect: 'manual', cache: 'no-store' }]));
    }
  }
});

test('PostHog alone shares anonymous image bytes without forwarding analytics to the origin', async t => {
  const { run, calls } = setup(t, [redirect(), new Response('image', { headers: { 'content-type': 'image/avif' } })]);
  const cookie = 'ph_phc_Example123_posthog=%7B%22distinct_id%22%3A%22abc%22%7D';
  const miss = await run(url, { headers: { cookie } });
  assert.equal(miss.headers.get('x-flaka-cache'), 'MISS');
  for (const headers of [{}, { cookie: 'ph_phc_Example123_posthog=another-visitor' }]) {
    const hit = await run(url, { headers });
    assert.equal(hit.headers.get('x-flaka-cache'), 'HIT');
    assert.equal(await hit.text(), 'image');
  }
  assert.deepEqual(calls, [url, location].map(address => [address, { redirect: 'manual', cache: 'no-store' }]));
});

test('mixed cookies, lookalikes and credentials still bypass a warm public image', async t => {
  const { run, calls, entries } = setup(t, []);
  entries.set(url, new Response('cached'));
  const cookie = 'ph_phc_Example123_posthog=analytics';
  for (const headers of [
    { cookie: `${cookie}; session=private` }, { cookie: `session=private; ${cookie}` },
    { cookie: `${cookie},session=private` }, { cookie: 'ph_phc_Example123_posthog_session=private' },
    { cookie: 'ph_phc_Example123_posthog=' }, { cookie, authorization: 'Bearer private' },
    { cookie, range: 'bytes=0-2' }, { cookie, origin: 'https://example.test' },
  ]) {
    const count = calls.length;
    await run(url, { headers });
    assert.equal(calls.length, count + 1);
    assert.equal(calls[count][0].headers.get('cookie'), headers.cookie);
  }
});

test('a longer edge or zone lifetime does not extend browser caching', async t => {
  const { run, entries } = setup(t, [redirect(), new Response('image', { headers: { 'content-type': 'image/avif' } })]);
  const miss = await run();
  assert.equal(miss.headers.get('cache-control'), 'public, max-age=300');
  const stored = entries.get(url);
  assert.match(stored.headers.get('cache-control'), /s-maxage=3600/);
  stored.headers.set('cache-control', 'public, max-age=14400, s-maxage=3600');
  const hit = await run();
  assert.equal(hit.headers.get('cache-control'), miss.headers.get('cache-control'));
  assert.equal(hit.headers.get('x-flaka-cache'), 'HIT');
  assert.equal(await hit.text(), 'image');
});

test('negotiated, signed, ambiguous, authenticated and partial requests bypass a warm cache', async t => {
  const { run, entries, calls } = setup(t, []);
  entries.set(url, new Response('cached'));
  for (const input of [url + '&width=640', url + '&X-Amz-Signature=x', url.replace('avif', 'svg'), url.split('&')[0],
    url.replace('Lake', '..%2FLake'),
    url.replace('image-optimizer', 'image-optimizer-old'), `${origin}/image-optimizer?key=photo.jpg&preset=booking-grid&width=640`]) {
    await run(input);
    assert.equal(calls.at(-1)[0].url, input);
  }
  for (const init of [{ method: 'HEAD' }, { method: 'POST' }, ...['cookie', 'authorization', 'range', 'if-none-match', 'x-amz-date', 'origin'].map(name => ({ headers: { [name]: 'x' } }))]) {
    const count = calls.length;
    await run(url, init);
    assert.equal(calls[count][0].url, url);
  }
});

test('never follows a different object, external host, signed redirect or private response', async t => {
  const responses = [];
  const { run, calls, entries } = setup(t, responses);
  for (const response of [redirect(location.replace('Lake', 'Forest')), redirect(location.replace(bucket, bucket + '.invalid')), redirect(location.replace(bucket, 'https://other.test')),
    redirect(location + '?signature=x'), redirect(location, { 'set-cookie': 'x' }), redirect(location, { 'cache-control': 'private' }),
    new Response('bad transform', { status: 400 })]) {
    const count = calls.length;
    responses.push(response);
    assert.equal(await run(), response);
    assert.equal(calls.length, count + 1);
    assert.equal(entries.size, 0);
  }
});

test('failed and uncacheable storage responses leave the original redirect intact', async t => {
  const responses = [];
  const { run, entries } = setup(t, responses);
  for (const image of [new Error('offline'), redirect(), new Response(null, { status: 403 }), new Response('html'),
    new Response('private', { headers: { 'content-type': 'image/avif', 'cache-control': 'no-store' } })]) {
    const original = redirect();
    responses.push(original, image);
    assert.equal(await run(), original);
    assert.equal(entries.size, 0);
  }
});

test('the preview only fetches public images from the fixed origin and tolerates cache outages', async t => {
  const { run, cache, calls } = setup(t, [redirect(), new Response('image', { headers: { 'content-type': 'image/avif' } })]);
  assert.equal((await run(preview + '/')).status, 404);
  assert.equal((await run(url.replace(origin, preview) + '&signature=x')).status, 404);
  assert.equal(calls.length, 0);
  cache.match = cache.put = async () => { throw new Error('unavailable'); };
  assert.equal(await (await run(url.replace(origin, preview))).text(), 'image');
  assert.equal(calls[0][0], url);
});


test('Flaka selects the prefix for any explicit transform, preset or export', async t => {
  const responses = [];
  const { run, entries } = setup(t, responses);
  const variants = [
    ['&width=400&height=300&fit=contain&quality=65&format=webp', 'transforms/v1/400x300/contain/webp/65', 'webp'],
    ['&width=400&height=300&fit=cover&quality=85&format=webp', 'transforms/v1/400x300/cover/webp/85', 'webp'],
    ['&width=400&height=300&fit=contain&format=png', 'transforms/v1/400x300/contain/png/lossless', 'png'],
    ['&preset=gallery&width=80&format=avif', 'gallery/v1/avif/80w', 'avif'],
    ['&format=jpg&v=1', 'formats/v1/jpeg/2048x1366', 'jpeg'],
  ];
  for (const [params, prefix, format] of variants) {
    const input = `${origin}/image-optimizer?key=2048x1366%2Fphotos%2Flake.png${params}`;
    const target = `${bucket}/${prefix}/photos/lake.png.${format === 'jpeg' ? 'jpg' : format}`;
    responses.push(redirect(target), new Response(prefix, { headers: { 'content-type': `image/${format}` } }));
    assert.equal(await (await run(input)).text(), prefix);
    assert.equal(await (await run(input)).text(), prefix);
  }
  assert.equal(entries.size, variants.length);
});
