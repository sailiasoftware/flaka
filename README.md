# AWS Image Optimizer

Maintained by [Sailia](https://sailia.com), booking and management software for activity and experience businesses.

This is a Lambda function that is used to decrease the network traffic and loading times for images hosted in an S3 bucket.

[![JCRnMG9.md.png](https://iili.io/JCRnMG9.md.png)](https://freeimage.host/i/JCRnMG9)

#### Process when an image is requested:
1) User makes request to API Gateway in the form "https://apiurl.com/image-optimizer?key=1280x720/path/to/file.jpg"
2) API invokes Lambda function. The string query "key" is used to determine the location of the requested object
3) Lambda function checks if an optimized version of the requested image exists in the optimized bucket (at the requested resolution).  (3.5) If The optimized image does not exist, the lambda function grabs the image from the master bucket and optimizes the image
4) The user is redirected to the location of the file. If the image has been optimized successfully, the redirection will be to the object in the optimized bucket.

The lambda function checks the file extension of the requested object. If it is not an accepted file format, then the user is redirected to the object in the master bucket.

### File types
PNG, JPEG/JPG and WebP files can be optimized.

### What happens during optimization?
Images are resized inside the requested bounds without enlargement. Ordinary browser requests negotiate WebP when supported; format-constrained requests explicitly encode JPEG or PNG.

### Resizing
- If a resolution is not specified (e.g. request url looks like "https://apiurl.com/image-optimizer?key=/path/to/file.jpg", then the default resolution (specified in ENV) is used
- If the requested resolution is greater than the original resolution of the image, then the image will not be resized
- **The requested resolution is a maximum bound that the resized image will fit inside of**. This means that it will keep the aspect ratio of the original image
- The requested resolution must be in the allowed resolutions (stored in ENV)

## Environment Variables
- ALLOWED_RESOLUTIONS - List of resolutions in the form "1280x720,1920x1080,800x600,2048x1366,1024x683"
- DEFAULT_RESOLUTION - String in the form "1280x720"
- MASTER_BUCKET - String. The aws name of the master bucket
- MASTER_URL - String. The url of the master bucket
- OPTIMIZED_BUCKET - String. The aws name of the optimized bucket
- OPTIMIZED_URL - String. The url of the optimized bucket

## Format-constrained exports

Use `?key=2048x1366%2Fpath%2Fphoto.webp&format=jpeg` for Google Things to do and other clients that require JPEG. `format=jpg` is an alias; `format=png` is also supported. This overrides the Accept header.

These requests use separate `formats/v1/jpeg/...original.webp.jpg` or `formats/v1/png/...original.webp.png` S3 cache keys, so an existing browser WebP cannot satisfy a JPEG request. Source names are retained in the key to avoid collisions. JPEG conversion uses quality 90 and flattens transparency onto white. EXIF orientation is applied before resizing, and metadata is removed. A photo whose pixels are sideways without EXIF information still needs manual correction.

Unsupported explicit formats or source types return 400. Failed explicit conversion returns 500, rather than redirecting to an incompatible original. Ordinary requests retain their existing cache paths and original-file fallback. Missing/invalid resolutions return 403. `X-Flaka-Build` identifies the deployed handler.

## Explicit transforms

`?key=path%2Fphoto.jpg&width=640&height=480&fit=cover&quality=75&format=webp`

Callers select a bounding box and encoding. `cover` centre crops and can enlarge to fill the exact box. `contain` keeps the entire image inside the box without enlarging it. Both apply EXIF orientation first. JPEG flattens transparency onto white. The requested format overrides Accept.

Set `ALLOWED_TRANSFORM_SIZES` to a comma-separated list such as `640x480,1280x720`. It defaults to `ALLOWED_RESOLUTIONS`. Each side must be a positive integer up to 2048. The allowlist limits how many variants one source can generate. For lossy formats, `quality` is optional; the first value is the default:

- `avif`: 50, 40, 60
- `webp`: 75, 65, 85
- `jpeg`: 90, 78, 85
- `png`: lossless; omit quality

Invalid transforms return 400. Conversion failures return 500. Cache paths include every output setting: `transforms/v1/<width>x<height>/<fit>/<format>/<quality-or-lossless>/<source>.<extension>`.

### Existing URLs

`legacy-presets.json` is empty by default. When upgrading a deployment that previously served preset URLs, package its frozen mappings as `legacy-presets.json` in the archive root. Those boxes are also allowed for explicit transforms. Exact matches reuse the original cache paths. Add new dimensions to configuration, not to the compatibility file. Resolution-in-key and format-constrained export URLs continue to work independently.

## Tests

Run `npm ci` and `npm test`. Tests generate image buffers locally and exercise conversion, dimensions, transparency, orientation and cache separation; no AWS calls are made.

## Manual deployment

This repository does not automatically deploy. The production function is `image-optimizer` in `eu-west-2`, currently Node.js 18 on Linux x86_64, with handler `index.handler`. Build dependencies for that platform, not from a macOS `node_modules` folder.

For a source-only update, retain the existing Linux dependencies if they match the lockfile. Include `index.js`, `image.js`, `transform.js` and `legacy-presets.json` at the archive root. For the existing Sailia deployment use `deployments/sailia/legacy-presets.json` in place of the empty file.

Before updating, save the deployed archive and current CodeSha256/RevisionId. Use `aws lambda update-function-code --publish` with `--revision-id` to avoid overwriting a concurrent change, then wait for the update to succeed.

The public image HTTP API (`43blo9kzje`, integration `zcpjcf5`) pins a published Lambda version. Publishing a new version alone does not make it public. Invoke the candidate directly and verify old and new URLs while the API is still pinned to the previous version. Give the new version the same existing API Gateway invocation permission, restricted to `43blo9kzje/*/*/image-optimizer`, then point the integration at its version-qualified ARN. The API stage automatically deploys integration changes. Keep the previous version and ARN for rollback.

Verify both the handler build header and actual image bytes through the public URL, including a cached JPEG request with a WebP Accept header. The API pin can be switched back to the previous published version for immediate rollback. The saved archive can also restore `$LATEST` using its current revision ID. No runtime or environment changes are needed.
