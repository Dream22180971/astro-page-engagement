# astro-page-engagement

[![test](https://github.com/Dream22180971/astro-page-engagement/actions/workflows/test.yml/badge.svg)](https://github.com/Dream22180971/astro-page-engagement/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)

Cookieless **page views and likes** for Astro and static sites, running on **Cloudflare Pages / Workers + D1**.

- Drop-in `<page-engagement>` web component (Shadow DOM, accessible, Chinese + English UI, light/dark friendly).
- Dependency-free server handler using D1 atomic upserts and a `(slug, visitor_id)` primary key for idempotent likes.
- No cookies, no third-party requests, no IP storage in application code.
- Optional weekly D1 → KV JSON snapshots via Cron Trigger + Healthchecks.io ping.
- Built for docs, handbooks, blogs and open-source learning sites.

Live example: [QA Handbook (qatest.seanwalter.cn)](https://qatest.seanwalter.cn/) — an open-source Chinese software testing handbook that uses this pattern in production ([source](https://github.com/Dream22180971/qa-handbook)).

中文简介：一个用在 Astro / 静态站点的轻量「阅读量 + 点赞」组件与 Cloudflare Worker / Pages `_worker.js` 后端，数据存 Cloudflare D1，无 Cookie、无第三方请求；支持同域统计、跨域白名单、健康检查和定时快照备份。

```mermaid
flowchart LR
  B["Browser<br/>&lt;page-engagement&gt;"] -->|POST /api/page-stats| W["Cloudflare Pages _worker.js<br/>or Worker"]
  W -->|atomic upsert| D[("Cloudflare D1")]
  C["Cron Trigger<br/>(optional)"] --> W
  W -->|snapshot JSON| K[("Workers KV")]
  M["Uptime monitor"] -->|GET /api/health| W
```

## What is included

| Path | Purpose |
| --- | --- |
| `worker/index.js` | Zero-dependency server handler (`fetch` + `scheduled`). Copy as `_worker.js` for Cloudflare Pages or deploy as a Worker. |
| `worker/schema.sql` | D1/SQLite schema: `page_stats` and `page_likes`. |
| `src/client.js` | `<page-engagement>` custom element (ESM, no build step). |
| `astro/Engagement.astro` | Astro wrapper component for the custom element. |
| `test/worker.test.js` | Node tests covering API validation, D1 behavior, concurrency, CORS and backup snapshots. |
| `demo/` | Zero-dependency local demo server and pages. |
| `wrangler.example.jsonc` | Reference Workers Static Assets + D1 + KV + Cron configuration. |

## Quick start

### 1. Create the D1 database

```bash
npx wrangler d1 create page-engagement-db
npx wrangler d1 execute page-engagement-db --remote --file=worker/schema.sql
```

Copy the returned `database_id` into your Wrangler configuration.

### 2. Deploy the API

**Option A — Cloudflare Workers with Static Assets (recommended, supports Cron backups)**

Use the layout in [`wrangler.example.jsonc`](wrangler.example.jsonc). `main` points to `worker/index.js` (copy the file into your repo or reference the installed package path), and the assets binding serves your built site:

```bash
npm run build
npx wrangler deploy
```

**Option B — Cloudflare Pages advanced mode (`_worker.js`)**

After building your site, copy the self-contained worker file to the output directory:

```bash
cp node_modules/astro-page-engagement/worker/index.js dist/_worker.js
# or copy worker/index.js if you vendored it in your repository
```

Example `wrangler.jsonc` for Pages:

```jsonc
{
  "name": "my-site",
  "compatibility_date": "2026-12-20",
  "pages_build_output_dir": "./dist",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "page-engagement-db",
      "database_id": "YOUR_DATABASE_ID"
    }
  ]
}
```

Then run `npx wrangler pages deploy --branch main`. The worker forwards non-`/api/*` requests to `env.ASSETS`, so existing static routing and redirects keep working. Cron-triggered backups are a Workers feature; on Pages, trigger a separate scheduled Worker if you want snapshots.

### 3. Add the frontend component

Vanilla HTML / any framework:

```html
<script type="module" src="/client.js"></script>
<page-engagement slug="guide/getting-started" locale="zh"></page-engagement>
```

Copy `node_modules/astro-page-engagement/src/client.js` to your public directory as `client.js`. The `slug` should uniquely identify the page (letters, numbers, `/`, `_`, `-`; max 120 characters). If omitted, the client uses the current pathname.

Astro:

```astro
---
import Engagement from 'astro-page-engagement/astro';
---

<Engagement slug="guide/getting-started" locale="zh" />
```

The Astro wrapper imports `astro-page-engagement/client` in a module script, so Astro bundles the custom element. Install from GitHub until the npm package is published:

```bash
npm install github:Dream22180971/astro-page-engagement
```

Component attributes:

| Attribute | Default | Description |
| --- | --- | --- |
| `slug` | current path (trimmed) | Page key in D1. Set explicitly for stable counts. |
| `endpoint` | `/api/page-stats` | API endpoint URL. |
| `locale` | from `<html lang>`, fallback `en` | `zh` or `en` UI strings. |
| `storage-key` | `page-engagement:visitor-id` | localStorage key for the random visitor id. |

CSS custom properties (inherit from the host page): `--pe-fg`, `--pe-border`, `--pe-bg`, `--pe-accent`, `--pe-accent-bg`, `--pe-focus`, `--pe-hover-bg`, `--pe-radius`, `--pe-gap`, `--pe-font`.

Events (bubbling, composed): `engagement:loaded` with `{ ok, views, likes, liked }` and `engagement:changed` with `{ views, likes, liked }`.

## API contract

### `POST /api/page-stats`

Request body (max 2048 bytes):

```json
{ "slug": "guide/getting-started", "action": "view", "visitorId": "optional-for-like" }
```

- `action`: `"view"` increments views atomically; `"like"` / `"unlike"` toggles one visitor's like and requires `visitorId` (8–64 characters, `[A-Za-z0-9-]`).
- `slug`: `^/?[A-Za-z0-9][A-Za-z0-9/_-]{0,119}$`.

Success response:

```json
{ "slug": "guide/getting-started", "views": 1025, "likes": 1024, "liked": false }
```

Errors: `400` (`invalid_json`, `invalid_body`, `invalid_slug`, `invalid_action`, `invalid_visitor`), `403` (`origin_not_allowed`), `405` (`method_not_allowed`), `413` (`payload_too_large`), `503` (`stats_unavailable`).

### `GET|HEAD /api/health`

Returns `200` with `{"ok":true,"db":"ok","service":"page-engagement"}` when D1 is reachable, or `503` otherwise. Use it with UptimeRobot and other uptime monitors.

### CORS and origins

Same-origin requests are always allowed. Cross-origin requests must match `ALLOWED_ORIGINS` (JSON array or comma-separated list); other origins receive `403 origin_not_allowed`. Preflight `OPTIONS` returns the matching CORS headers.

```jsonc
// wrangler.jsonc vars
"vars": {
  "ALLOWED_ORIGINS": "[\"https://example.com\", \"https://www.example.com\"]",
  "BASELINE_VIEWS": "0",
  "BASELINE_LIKES": "0",
  "SERVICE_NAME": "page-engagement"
}
```

## Configuration

| Binding / variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DB` | yes | — | D1 binding containing `worker/schema.sql`. |
| `ASSETS` | for `_worker.js` / Workers static assets | — | Static assets binding; serves non-API requests. |
| `ENGAGEMENT_KV` | for scheduled backups | — | KV namespace for JSON snapshots. |
| `HEALTHCHECKS_PING_URL` | no | — | Optional Healthchecks.io ping URL called after a successful snapshot. |
| `ALLOWED_ORIGINS` | no | same-origin only | Cross-origin allowlist (JSON array or comma-separated). |
| `BASELINE_VIEWS` | no | `0` | Starting views for newly seen slugs. Existing rows keep their stored count. |
| `BASELINE_LIKES` | no | `0` | Starting likes for newly seen slugs. |
| `BACKUP_PREFIX` | no | `page-engagement:backup:` | KV key prefix for snapshots. |
| `BACKUP_RETENTION_DAYS` | no | `90` | TTL for dated KV snapshots (minimum 1 day; respects KV's 60s minimum). |
| `SERVICE_NAME` | no | `page-engagement` | Value returned in `/api/health`. |

Programmatic customization is also available:

```js
import { createWorker } from 'astro-page-engagement';

export default createWorker({
  allowedOrigins: ['https://docs.example.com'],
  baselineViews: 1000,
  baselineLikes: 1000,
  serviceName: 'docs-engagement',
});
```

## Scheduled D1 snapshot (optional)

Add a Cron Trigger and KV binding in `wrangler.jsonc` (see `wrangler.example.jsonc`):

```jsonc
{
  "triggers": { "crons": ["15 3 * * 1"] },
  "kv_namespaces": [{ "binding": "ENGAGEMENT_KV", "id": "YOUR_KV_ID" }]
}
```

Each run writes:

- `page-engagement:backup:YYYY-MM-DD` — full JSON snapshot with TTL (`BACKUP_RETENTION_DAYS`, default 90 days).
- `page-engagement:backup:latest` — most recent snapshot without expiry.

Snapshot shape:

```json
{
  "generatedAt": "2026-12-21T03:15:00.000Z",
  "baseline": { "views": 0, "likes": 0 },
  "stats": [{ "slug": "guide/start", "views": 42, "likes_base": 0 }],
  "likes": [{ "slug": "guide/start", "visitor_id": "..." }]
}
```

Restore with `wrangler kv key get` and re-import into D1. If `ENGAGEMENT_KV` is missing, the scheduled handler throws so Cloudflare marks the run as failed (visible in Cron logs) instead of silently skipping backups.

## Local demo and tests

Requires Node.js 22.5+ (`node:sqlite` is used by the demo and tests; the Cloudflare worker itself has no Node-specific dependencies).

```bash
npm test     # node --test
npm run demo # http://127.0.0.1:4399
```

The demo starts an in-memory SQLite-backed D1 adapter, serves `demo/public/*` and mounts the same `worker/index.js` handler under `/api/*`.

## Privacy and limitations

- **No cookies, no fingerprinting, no IP storage in this code.** The browser keeps a random UUID in `localStorage` so likes are idempotent per browser/page. Clearing site data resets it.
- **Likes are unauthenticated.** They are lightweight "was this helpful?" feedback, not a voting or anti-fraud system. One visitor can like a page once and unlike it at any time.
- **Views count requests, not unique people.** Reloads increment views; bots are not filtered out.
- **Cloudflare infrastructure logs** (if enabled on your account) are governed by Cloudflare's policies, not this repository.
- Changing `BASELINE_*` later only affects new slugs; existing `page_stats` rows keep their stored values.
- The UI is translatable by editing the small `STRINGS` map in `src/client.js`; additional locales are a PR-friendly extension.

## Development notes

- Node built-in `node:sqlite` is experimental in Node 22/24; a warning may appear during tests. For production, Cloudflare D1 is the database.
- The client is plain ESM with no build step. If you use Astro, prefer the wrapper; otherwise copy `src/client.js` to your static directory.
- No runtime npm dependencies. `package.json` uses ESM and exports `./client`, `./schema.sql` and `./astro`.

## Contributing

Issues and PRs are welcome — especially D1/Workers deployment edge cases, accessibility improvements and additional UI strings. Please run `npm test` before opening a PR.

## License

[MIT](LICENSE) © 2026 Hongen Qiao (Sean)
