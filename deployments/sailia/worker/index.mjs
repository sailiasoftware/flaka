/*! Sailia booking card cache. Source and rollback: github.com/sailiasoftware/flaka (deployments/sailia/worker). */
import presets from '../legacy-presets.json' with { type: 'json' };

const cards = presets['booking-grid'];
const origin = 'https://images.sailia.com';
const preview = 'https://flaka-image-cache-preview.georgelewis.workers.dev';
const bucket = 'https://sailiabucket-optimized-images.s3.eu-west-2.amazonaws.com';
const publicKey = /^(?:bookingGridFolderImages|bookingGridGiftCardImages|sessionImages|activityTypeImages|tenants\/\d+\/(?:tenant-images|booking-grid-images)\/upl_[a-z0-9]+)\/[^/\\?\x00-\x1f]+\.(?:jpg|jpeg|png|webp)$/i;

function cardDestination(request, url) {
  if (request.method !== 'GET' || url.pathname !== '/image-optimizer') return;
  for (const name of request.headers.keys()) {
    if (['authorization', 'cookie', 'range', 'x-api-key'].includes(name) || name.startsWith('if-') || name.startsWith('x-amz-')) return;
  }
  if (/no-store|no-cache/i.test(request.headers.get('cache-control') || '')) return;

  const { key, width, height, fit, format, quality } = Object.fromEntries(url.searchParams);
  if (url.searchParams.size !== 6 || !publicKey.test(key) || fit !== cards.fit) return;
  if (!Object.hasOwn(cards.heights, width) || height !== String(cards.heights[width])) return;
  if (!Object.hasOwn(cards.quality, format) || quality !== String(cards.quality[format])) return;

  const path = key.split('/').map(encodeURIComponent).join('/');
  return `${bucket}/booking-grid/v1/${format}/${width}w/${path}.${format === 'jpeg' ? 'jpg' : format}`;
}

function shareable(response) {
  const headers = response.headers;
  return !headers.has('set-cookie') && !headers.has('vary') &&
    !/private|no-store|no-cache|max-age\s*=\s*0/i.test(headers.get('cache-control') || '');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const destination = cardDestination(request, url);
    if (url.origin !== origin && (url.origin !== preview || !destination)) {
      return new Response('Not found', { status: 404 });
    }
    if (!destination) return fetch(request);

    // Keep image bytes separate from Cloudflare's ordinary origin/redirect cache.
    let cache;
    try {
      cache = await caches.open('flaka-booking-grid-v1');
      const hit = await cache.match(request.url);
      if (hit) return hit;
    } catch {
      console.warn('Flaka cache read failed');
    }

    const options = { redirect: 'manual', cache: 'no-store' };
    const redirect = await fetch(origin + url.pathname + url.search, options);
    if (redirect.status !== 301 || redirect.headers.get('location') !== destination || !shareable(redirect)) return redirect;

    try {
      const image = await fetch(destination, options);
      const type = image.headers.get('content-type');
      if (image.status !== 200 || !image.body || type !== `image/${url.searchParams.get('format')}` || !shareable(image)) return redirect;

      const headers = new Headers({
        'Content-Type': type,
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'X-Flaka-Cache': 'MISS',
      });
      const build = redirect.headers.get('x-flaka-build');
      if (build) headers.set('X-Flaka-Build', build);
      const response = new Response(image.body, { headers });
      if (cache) {
        const stored = response.clone();
        stored.headers.set('X-Flaka-Cache', 'HIT');
        stored.headers.set('Cache-Control', 'public, max-age=300, s-maxage=3600');
        ctx.waitUntil(cache.put(request.url, stored).catch(() => console.warn('Flaka cache write failed')));
      }
      return response;
    } catch {
      // Retain the original redirect so the browser can still request the image.
      return redirect;
    }
  },
};
