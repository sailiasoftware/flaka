/*! Flaka public image cache. Source and rollback: https://github.com/sailiasoftware/flaka#sailias-cloudflare-worker */
const origin = 'https://images.sailia.com';
const preview = 'https://flaka-image-cache-preview.georgelewis.workers.dev';
const bucket = 'https://sailiabucket-optimized-images.s3.eu-west-2.amazonaws.com';
const browserCache = 'public, max-age=300';
const options = Object.freeze({ redirect: 'manual', cache: 'no-store' });
const parameters = new Set(['key', 'width', 'height', 'fit', 'quality', 'format', 'preset', 'v']);

// Flaka owns the allowed transforms. Never share responses negotiated via Accept.
function publicImage(request, url) {
  if (request.method !== 'GET' || url.pathname !== '/image-optimizer') return;
  // Only a single PostHog analytics cookie is anonymous. Origin fetches below use URLs without cookies.
  const cookie = request.headers.get('cookie');
  if (cookie !== null && !/^ph_phc_[a-zA-Z0-9]+_posthog=[^;,\s]+$/.test(cookie)) return;
  for (const name of request.headers.keys()) {
    if (['authorization', 'range', 'x-api-key', 'origin'].includes(name) || name.startsWith('if-') || name.startsWith('x-amz-')) return;
  }
  if (/no-store|no-cache/i.test(request.headers.get('cache-control') || '')) return;
  const query = url.searchParams;
  for (const name of query.keys()) {
    if (!parameters.has(name) || query.getAll(name).length !== 1) return;
  }
  const key = query.get('key');
  if (!key || !/\.(jpe?g|png|webp)$/i.test(key) || /(^|\/)\.\.?($|\/)|[?\\\x00-\x1f]/.test(key)) return;
  const format = query.get('format') === 'jpg' ? 'jpeg' : query.get('format');
  if (!['avif', 'webp', 'jpeg', 'png'].includes(format)) return;
  const source = key.replace(/^\/+/, '').replace(/^\d+x\d+\//, '');
  const path = source.split('/').map(encodeURIComponent).join('/');
  return { format, suffix: `/${path}.${format === 'jpeg' ? 'jpg' : format}` };
}

function shareable(response) {
  const headers = response.headers;
  return !headers.has('set-cookie') && !headers.has('vary') &&
    !/private|no-store|no-cache|max-age\s*=\s*0/i.test(headers.get('cache-control') || '');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.origin === origin) ctx.passThroughOnException();
    const variant = publicImage(request, url);
    if (url.origin !== origin && (url.origin !== preview || !variant)) {
      return new Response('Not found', { status: 404 });
    }
    if (!variant) return fetch(request);

    // Keep bytes separate from the underlying origin's redirect cache.
    let cache;
    try {
      cache = await caches.open('flaka-images-v1');
      const hit = await cache.match(request.url);
      if (hit) {
        // Cloudflare can apply the zone's longer browser TTL to cached responses.
        const response = new Response(hit.body, hit);
        response.headers.set('Cache-Control', browserCache);
        return response;
      }
    } catch {
      console.warn('Flaka cache read failed');
    }

    const redirect = await fetch(origin + url.pathname + url.search, options);
    if (redirect.status !== 301 || !shareable(redirect)) return redirect;
    const location = redirect.headers.get('location');
    if (!location?.startsWith(bucket + '/') || /[?#\\]/.test(location) || !location.endsWith(variant.suffix)) return redirect;

    try {
      const image = await fetch(location, options);
      const type = image.headers.get('content-type');
      if (image.status !== 200 || !image.body || type !== `image/${variant.format}` || !shareable(image)) return redirect;

      const headers = new Headers({
        'Content-Type': type,
        'Cache-Control': browserCache,
        'X-Content-Type-Options': 'nosniff',
        'X-Flaka-Cache': 'MISS',
      });
      const build = redirect.headers.get('x-flaka-build');
      if (build) headers.set('X-Flaka-Build', build);
      const response = new Response(image.body, { headers });
      if (cache) {
        const stored = response.clone();
        stored.headers.set('X-Flaka-Cache', 'HIT');
        stored.headers.set('Cache-Control', `${browserCache}, s-maxage=3600`);
        ctx.waitUntil(cache.put(request.url, stored).catch(() => console.warn('Flaka cache write failed')));
      }
      return response;
    } catch {
      // Preserve the browser's original path to S3 if the internal download fails.
      return redirect;
    }
  },
};
