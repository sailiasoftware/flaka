'use strict';

const sharp = require('sharp');

// null preserves the ordinary browser path; false denotes an invalid request.
function getExplicitFormat(value) {
  if (value === undefined || value === null) return null;
  if (value === 'jpg' || value === 'jpeg') return 'jpeg';
  if (value === 'png') return 'png';
  return false;
}

function getOptimizedKey(key, format) {
  if (!format) return key;
  const extension = format === 'jpeg' ? 'jpg' : 'png';
  // Keep legacy/browser variants out of the format-constrained cache.
  return `formats/v1/${format}/${key}.${extension}`;
}

function clientAcceptsWebp(headers) {
  const raw = headers.accept || headers.Accept;
  const accept = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.join(',') : '';
  return accept.includes('image/webp');
}

// Gallery sizes are bounds, whereas grid cards promise exact dimensions.
const BOOKING_GRID_WIDTHS = new Set([160, 240, 320, 480, 640, 960, 1280, 1920]);

const GALLERY_WIDTHS = new Set([32, 50, 64, 80, 100, 150, 320, 480, 640, 800, 960, 1280, 1600, 2048]);

function getPresetRequest(query) {
  if (query.preset === undefined || query.preset === null) return null;
  if (!['booking-grid', 'gallery'].includes(query.preset) || typeof query.key !== 'string') return false;
  const gallery = query.preset === 'gallery';
  const widths = gallery ? GALLERY_WIDTHS : BOOKING_GRID_WIDTHS;
  if (typeof query.width !== 'string' || !/^[1-9]\d*$/.test(query.width) || !widths.has(Number(query.width))) return false;
  const format = query.format === undefined ? 'webp' : query.format;
  if (!['avif', 'webp', 'jpeg'].includes(format)) return false;
  const masterKey = query.key.replace(/^\/+/, '').replace(/^\d+x\d+\//, '');
  if (!/\.(jpe?g|png|webp)$/i.test(masterKey) || /(^|\/)\.\.?($|\/)|[\u0000-\u001f]/.test(masterKey)) return false;
  const width = Number(query.width);
  const extension = format === 'jpeg' ? 'jpg' : format;
  // Bound tall originals too, so a portrait cannot trigger an unbounded AVIF encode.
  const height = gallery ? Math.min(width * 2, 2048) : Math.round(width / 1.57);
  return {
    masterKey, width, height, format,
    optimizedKey: `${query.preset}/v1/${format}/${width}w/${masterKey}.${extension}`,
  };
}

async function optimize(s3Object, width, height, headers, format, preset = null) {
  const image = sharp(s3Object.Body);
  if (format) image.rotate(); // Apply EXIF orientation before resizing.
  image.resize({
    fit: preset === 'booking-grid' ? sharp.fit.cover : sharp.fit.inside,
    width, height,
    // Card variants promise exact dimensions; ordinary exports never enlarge.
    withoutEnlargement: preset !== 'booking-grid',
  });

  let contentType;
  if (format === 'jpeg') {
    image.flatten({ background: '#ffffff' }).jpeg({ quality: preset === 'booking-grid' ? 78 : 90 });
    contentType = 'image/jpeg';
  } else if (format === 'avif') {
    // Higher effort timed out on large photos within the 10-second Lambda limit.
    image.avif({ quality: 50, effort: 1 });
    contentType = 'image/avif';
  } else if (format === 'webp') {
    image.webp({ quality: 75, effort: 4 });
    contentType = 'image/webp';
  } else if (format === 'png') {
    image.png();
    contentType = 'image/png';
  } else if (clientAcceptsWebp(headers)) {
    image.webp();
    contentType = 'image/webp';
  } else {
    // Sharp otherwise preserves the input format, so label it from its bytes.
    const metadata = await sharp(s3Object.Body).metadata();
    contentType = `image/${metadata.format === 'jpeg' ? 'jpeg' : metadata.format}`;
  }

  return { buffer: await image.toBuffer(), contentType };
}

module.exports = { getExplicitFormat, getOptimizedKey, getPresetRequest, optimize };
