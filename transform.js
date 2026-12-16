'use strict';

const legacy = require('./legacy-presets.json');
const sizes = new Set((process.env.ALLOWED_TRANSFORM_SIZES || process.env.ALLOWED_RESOLUTIONS || '').split(/\s*,\s*/));
const qualities = { avif: [50, 40, 60], webp: [75, 65, 85], jpeg: [90, 78, 85], png: [] };

// Only identical transformations can reuse an existing immutable cache entry.
// This table can be removed with the old URL scheme; new sizes use configuration.
const aliases = new Map();
for (const [name, preset] of Object.entries(legacy)) {
  for (const [width, height] of Object.entries(preset.heights)) {
    const size = `${width}x${height}`;
    sizes.add(size);
    for (const [format, quality] of Object.entries(preset.quality)) {
      aliases.set(`${size}/${preset.fit}/${format}/${quality}`, `${name}/v1/${format}/${width}w`);
    }
  }
}

function legacyOptions(query) {
  if (typeof query.preset !== 'string' || !Object.hasOwn(legacy, query.preset)) return false;
  const preset = legacy[query.preset];
  if (typeof query.width !== 'string' || !Object.hasOwn(preset.heights, query.width)) return false;
  if (query.height !== undefined || query.fit !== undefined || query.quality !== undefined) return false;
  const format = query.format === undefined ? 'webp' : query.format;
  if (typeof format !== 'string' || !Object.hasOwn(preset.quality, format)) return false;
  return {
    width: query.width, height: String(preset.heights[query.width]), fit: preset.fit, format,
    quality: String(preset.quality[format]),
  };
}

// null selects the original resolution-in-key API; false rejects invalid input.
function getTransformRequest(query) {
  const options = query.preset === undefined ? query : legacyOptions(query);
  if (!options) return false;
  const { width, height, fit, format, quality } = options;
  if ([width, height, fit, quality].every(value => value === undefined)) return null;
  for (const side of [width, height]) {
    if (typeof side !== 'string' || !/^[1-9]\d{0,3}$/.test(side) || Number(side) > 2048) return false;
  }
  const size = `${width}x${height}`;
  if (!sizes.has(size) || !['cover', 'contain'].includes(fit)) return false;
  if (typeof format !== 'string' || !Object.hasOwn(qualities, format)) return false;
  const allowed = qualities[format];
  if (quality !== undefined && !allowed.some(value => String(value) === quality)) return false;
  const level = quality === undefined ? allowed[0] : Number(quality);
  if (typeof query.key !== 'string') return false;
  const masterKey = query.key.replace(/^\/+/, '').replace(/^\d+x\d+\//, '');
  if (!/\.(jpe?g|png|webp)$/i.test(masterKey) || /(^|\/)\.\.?($|\/)|[\u0000-\u001f]/.test(masterKey)) return false;
  const variant = `${size}/${fit}/${format}/${level ?? 'lossless'}`;
  const prefix = aliases.get(variant) || `transforms/v1/${variant}`;
  const extension = format === 'jpeg' ? 'jpg' : format;
  return {
    width: Number(width), height: Number(height), fit, format, quality: level, masterKey,
    optimizedKey: `${prefix}/${masterKey}.${extension}`,
  };
}

module.exports = { getTransformRequest };
