# AWS Image Optimizer

Maintained by [Sailia](https://sailia.com), booking and management software for activity and experience businesses.

This is a Lambda function that is used to decrease the network traffic and loading times for images hosted in an S3 bucket.

[![JCRnMG9.md.png](https://iili.io/JCRnMG9.md.png)](https://freeimage.host/i/JCRnMG9)

## Sailia's Cloudflare Worker

The [public image Worker](deployments/sailia/worker/index.mjs) sits in front of the existing Lambda **only when its route is enabled**. It avoids a browser redirect to S3 and a Lambda request on cache hits. [Wrangler configuration](deployments/sailia/worker/wrangler.jsonc) is the source of truth. Change it here, not in the dashboard editor. Lambda packaging and deployment are separate.

| Worker in the Sailia account | Where it runs |
| --- | --- |
| `flaka-image-cache-preview` | `flaka-image-cache-preview.georgelewis.workers.dev` only. Uses the public image origin and returns 404 for unsupported requests. |
| `flaka-image-cache` | Production route `https://images.sailia.com/image-optimizer*`. Check **sailia.com → Workers Routes** for the active mapping. No DNS change or custom domain. |

Only anonymous GETs for public images with an explicit output format are eligible. Flaka validates the transformation and selects the storage path. The Worker checks the optimised S3 host, source path, extension and response type before serving the image bytes. On storage failure it returns Flaka's redirect. Format-negotiated, signed, conditional and range requests keep going to the original endpoint on the production route.

**Public image requests are cookieless at the origin.** In Cloudflare → sailia.com → Rules → Request Header Transform Rules, `Flaka: remove cookies from public image requests` removes the `Cookie` request header before the Worker runs. This zone rule is managed separately from Wrangler:

```text
(http.host eq "images.sailia.com" and http.request.uri.path eq "/image-optimizer" and http.request.method in {"GET" "HEAD"})
```

Do not use this endpoint for images that require a session. The rule leaves `Authorization` intact. The Worker still bypasses its cache if it receives cookies (for example, if the rule is disabled). The preview hostname is outside this zone and rejects cookie-bearing requests.

To verify the rule, repeat a warm public image GET on production with `Cookie: example=1; another=2`. Expect the same bytes and `X-Flaka-Cache: HIT`. Disable the named rule to restore cookie forwarding and the original bypass. Removing the Worker route alone does not disable the rule.

**Deploy and verify.** Run `npm ci && npm test` at the root with Node 22.19+ and then, from `deployments/sailia/worker`, use the Sailia Cloudflare account. Include the source link in the version message so anyone looking at **Cloudflare → Deployments** can find the exact code and operating instructions:

```sh
revision=$(git rev-parse HEAD)
message="Flaka public image cache · https://github.com/sailiasoftware/flaka/tree/$revision#sailias-cloudflare-worker"
npx wrangler@4.175.0 deploy --env='' --dry-run --message "$message"
npx wrangler@4.175.0 deploy --env='' --message "$message"   # preview only
```

Copy a public image’s full `image-optimizer` URL with an explicit format. Substitute only the preview hostname. Request it twice with `curl -sS -D - -o /dev/null` (GET, no `-L`). Expect 200, the requested image MIME type, `X-Flaka-Build` and `X-Flaka-Cache: MISS` then `HIT` at the same location after the asynchronous write. Compare the bytes to `curl -fsSL -H "Cache-Control: no-cache"` on the original production URL. This bypasses the Worker cache even when the production route is active. Check AVIF, WebP and JPEG. Confirm an extra query parameter returns 404 on preview. A dashboard editor preview is not a cache test.

**Production is a separate manual release.** After preview checks and release approval, run `npx wrangler@4.175.0 deploy --env production --message "$message"` from the same clean checkout with the same revision and message. Confirm the route, repeat the checks on the live host and verify a legacy URL still redirects. Watch errors in Workers & Pages. Merging this repository deploys neither service.

**Rollback:** remove the production route under **sailia.com → Workers Routes** to restore the AWS redirect path immediately for new requests. Leave the proxied DNS record alone. For a code-only rollback, restore a known good **image cache** version in the Worker's Deployments tab and revert the matching change here. Never roll back to the initial Hello World template while the route is active.

**Freshness:** the cache uses the full URL, including all transform parameters. Each Cloudflare location fills independently (one hour at the edge, five minutes in browsers). Use a new object key for a replacement: reusing a key can leave the old derivative in S3 even after edge expiry. For an urgent single variant, correct the derivative first and purge the exact public URL including its query in Cloudflare, then verify the bytes. If needed, change the named cache version in the Worker and redeploy to bypass all previous entries. Already cached browser responses can last until expiry.

#### Process at the AWS origin:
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
