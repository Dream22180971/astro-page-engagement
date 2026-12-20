import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from '../dev/sqlite-d1.js';
import worker, { createWorker } from '../worker/index.js';

const schema = readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8');
const SITE = 'https://site.example';

function makeEnv(extra = {}) {
  const DB = createSqliteD1(schema);
  const kv = new Map();
  const env = {
    DB,
    ASSETS: {
      async fetch(request) {
        return new Response(`asset:${new URL(request.url).pathname}`, { status: 200 });
      },
    },
    ...extra,
  };
  return { env, kv };
}

const workerWithConfig = createWorker({
  allowedOrigins: ['https://allowed.example'],
  baselineViews: 100,
  baselineLikes: 50,
  backupRetentionSeconds: 3600,
  serviceName: 'test-engagement',
});

function apiRequest(init = {}) {
  const headers = new Headers({ 'content-type': 'application/json', ...(init.headers || {}) });
  return new Request(`${SITE}/api/page-stats`, { ...init, headers });
}

function post(payload, { origin = SITE, headers = {} } = {}) {
  return workerWithConfig.fetch(
    apiRequest({
      method: 'POST',
      headers: { origin, ...headers },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    }),
    currentEnv,
  );
}

// A default env is refreshed per test.
let currentEnv;
function setup(extra = {}) {
  const { env, kv } = makeEnv(extra);
  currentEnv = env;
  return { env, kv };
}

test('health endpoint returns JSON and supports HEAD', async () => {
  const { env } = setup();
  const get = await workerWithConfig.fetch(new Request(`${SITE}/api/health`), env);
  assert.equal(get.status, 200);
  assert.deepEqual(await get.json(), { ok: true, db: 'ok', service: 'test-engagement' });
  assert.equal(get.headers.get('cache-control'), 'no-store');

  const head = await workerWithConfig.fetch(new Request(`${SITE}/api/health`, { method: 'HEAD' }), env);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const postMethod = await workerWithConfig.fetch(new Request(`${SITE}/api/health`, { method: 'POST' }), env);
  assert.equal(postMethod.status, 405);
  assert.equal(postMethod.headers.get('allow'), 'GET, HEAD');
});

test('non-API requests are passed to ASSETS; unknown API routes are JSON 404', async () => {
  const { env } = setup();
  const asset = await workerWithConfig.fetch(new Request(`${SITE}/guide/`), env);
  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), 'asset:/guide/');

  const unknown = await workerWithConfig.fetch(new Request(`${SITE}/api/nope`), env);
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: 'not_found' });

  const noAssets = await workerWithConfig.fetch(new Request(`${SITE}/guide/`), {});
  assert.equal(noAssets.status, 404);
});

test('GET is rejected and CORS only allows configured origins or same-origin', async () => {
  const { env } = setup();

  const get = await post({ slug: 'a', action: 'view' }, { headers: {} });
  currentEnv = env;
  const wrongMethod = await workerWithConfig.fetch(
    apiRequest({ method: 'GET', headers: { origin: SITE } }),
    env,
  );
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');

  const allowed = await workerWithConfig.fetch(
    apiRequest({ method: 'OPTIONS', headers: { origin: 'https://allowed.example' } }),
    env,
  );
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://allowed.example');
  assert.equal(allowed.headers.get('access-control-allow-methods'), 'POST, OPTIONS');

  const sameOrigin = await workerWithConfig.fetch(
    apiRequest({ method: 'OPTIONS', headers: { origin: SITE } }),
    env,
  );
  assert.equal(sameOrigin.status, 204);
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), SITE);

  const denied = await post({ slug: 'a', action: 'view' }, { origin: 'https://evil.example' });
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: 'origin_not_allowed' });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  assert.equal(get.status, 200); // sanity check that `post` uses the refreshed env
});

test('request validation returns precise 400/413 errors', async () => {
  setup();

  const invalidJson = await post('{');
  assert.equal(invalidJson.status, 400);
  assert.deepEqual(await invalidJson.json(), { error: 'invalid_json' });

  const invalidBody = await post([]);
  assert.equal(invalidBody.status, 400);
  assert.deepEqual(await invalidBody.json(), { error: 'invalid_body' });

  for (const slug of ['', '-bad', 'bad slug', 'a?b', 'a'.repeat(121), '中文']) {
    const res = await post({ slug, action: 'view' });
    assert.equal(res.status, 400, `slug=${slug}`);
    assert.deepEqual(await res.json(), { error: 'invalid_slug' });
  }

  const badAction = await post({ slug: 'doc', action: 'delete' });
  assert.equal(badAction.status, 400);
  assert.deepEqual(await badAction.json(), { error: 'invalid_action' });

  const missingVisitor = await post({ slug: 'doc', action: 'like' });
  assert.equal(missingVisitor.status, 400);
  assert.deepEqual(await missingVisitor.json(), { error: 'invalid_visitor' });

  const shortVisitor = await post({ slug: 'doc', action: 'like', visitorId: 'short' });
  assert.equal(shortVisitor.status, 400);

  const oversize = await post({ slug: 'doc', action: 'view', pad: 'x'.repeat(3000) });
  assert.equal(oversize.status, 413);
  assert.deepEqual(await oversize.json(), { error: 'payload_too_large' });
});

test('views and likes follow baseline, idempotency and visitor isolation', async () => {
  setup();
  const visitorA = 'visitor-aaaa-0001';
  const visitorB = 'visitor-bbbb-0002';

  let res = await post({ slug: 'guide/start', action: 'view', visitorId: visitorA });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 101, likes: 50, liked: false });

  res = await post({ slug: 'guide/start', action: 'view', visitorId: visitorB });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 102, likes: 50, liked: false });

  res = await post({ slug: 'guide/start', action: 'like', visitorId: visitorA });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 102, likes: 51, liked: true });

  res = await post({ slug: 'guide/start', action: 'like', visitorId: visitorA });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 102, likes: 51, liked: true });

  res = await post({ slug: 'guide/start', action: 'view', visitorId: visitorB });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 103, likes: 51, liked: false });

  res = await post({ slug: 'guide/start', action: 'view', visitorId: visitorA });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 104, likes: 51, liked: true });

  res = await post({ slug: 'guide/start', action: 'unlike', visitorId: visitorB });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 104, likes: 51, liked: false });

  res = await post({ slug: 'guide/start', action: 'unlike', visitorId: visitorA });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 104, likes: 50, liked: false });

  res = await post({ slug: 'guide/start', action: 'unlike', visitorId: visitorA });
  assert.deepEqual(await res.json(), { slug: 'guide/start', views: 104, likes: 50, liked: false });

  const otherPage = await post({ slug: 'guide/other', action: 'view' });
  assert.deepEqual(await otherPage.json(), { slug: 'guide/other', views: 101, likes: 50, liked: false });
});

test('concurrent views and likes are counted atomically and likes stay idempotent', async () => {
  setup();
  const slug = 'guide/concurrent';
  const viewVisitor = 'visitor-concurrent-1';

  const views = await Promise.all(
    Array.from({ length: 25 }, () => post({ slug, action: 'view', visitorId: viewVisitor })),
  );
  assert.ok(views.every((res) => res.status === 200));
  const afterViews = await post({ slug, action: 'view', visitorId: viewVisitor });
  assert.equal((await afterViews.json()).views, 100 + 26);

  const likeVisitor = 'visitor-concurrent-like';
  const likes = await Promise.all(
    Array.from({ length: 10 }, () => post({ slug, action: 'like', visitorId: likeVisitor })),
  );
  for (const res of likes) {
    const body = await res.json();
    assert.equal(body.likes, 51);
    assert.equal(body.liked, true);
  }

  const unlike = await post({ slug, action: 'unlike', visitorId: likeVisitor });
  assert.equal((await unlike.json()).likes, 50);
});

test('missing DB bindings return 503 without throwing', async () => {
  const { env } = setup();
  delete env.DB;

  const stats = await workerWithConfig.fetch(
    apiRequest({ method: 'POST', headers: { origin: SITE }, body: JSON.stringify({ slug: 'doc', action: 'view' }) }),
    env,
  );
  assert.equal(stats.status, 503);
  assert.deepEqual(await stats.json(), { error: 'stats_unavailable' });

  const health = await workerWithConfig.fetch(new Request(`${SITE}/api/health`), env);
  assert.equal(health.status, 503);
  assert.deepEqual(await health.json(), { ok: false, db: 'unavailable' });
});

test('scheduled handler snapshots D1 to KV and pings Healthchecks when configured', async () => {
  const { env, kv } = setup();
  await post({ slug: 'guide/backup', action: 'view', visitorId: 'visitor-backup-01' });
  await post({ slug: 'guide/backup', action: 'like', visitorId: 'visitor-backup-01' });

  const writes = [];
  env.ENGAGEMENT_KV = {
    async put(key, value, options) {
      writes.push({ key, value, options });
      kv.set(key, { value, options });
    },
  };
  env.HEALTHCHECKS_PING_URL = 'https://hc.example/ping/abc';

  const originalFetch = globalThis.fetch;
  const pings = [];
  globalThis.fetch = async (url, init) => {
    pings.push({ url: String(url), init });
    return new Response('OK', { status: 200 });
  };
  try {
    await workerWithConfig.scheduled(
      { scheduledTime: Date.UTC(2026, 11, 21, 3, 15, 0) },
      env,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(pings.map((p) => p.url), ['https://hc.example/ping/abc']);
  const latest = writes.find((w) => w.key === 'page-engagement:backup:latest');
  const dated = writes.find((w) => w.key === 'page-engagement:backup:2026-12-21');
  assert.ok(latest && dated);
  assert.equal(dated.options.expirationTtl, 3600);
  assert.equal(latest.options, undefined);

  const snapshot = JSON.parse(latest.value);
  assert.equal(snapshot.generatedAt, '2026-12-21T03:15:00.000Z');
  assert.deepEqual(snapshot.baseline, { views: 100, likes: 50 });
  assert.equal(snapshot.stats.length, 1);
  assert.equal(snapshot.stats[0].slug, 'guide/backup');
  assert.equal(snapshot.likes.length, 1);
  assert.equal(snapshot.likes[0].visitor_id, 'visitor-backup-01');
});

test('scheduled handler fails loudly when DB or KV bindings are missing', async () => {
  const { env } = setup();
  await assert.rejects(
    () => workerWithConfig.scheduled({ scheduledTime: Date.now() }, { ...env, ENGAGEMENT_KV: undefined }),
    /ENGAGEMENT_KV binding missing/,
  );
  await assert.rejects(
    () => workerWithConfig.scheduled({ scheduledTime: Date.now() }, { DB: env.DB }),
    /ENGAGEMENT_KV binding missing/,
  );
  await assert.rejects(
    () => workerWithConfig.scheduled({ scheduledTime: Date.now() }, { ENGAGEMENT_KV: { put() {} } }),
    /DB binding missing/,
  );
});

test('default worker reads configuration from environment variables', async () => {
  const { env } = makeEnv({
    ALLOWED_ORIGINS: '["https://a.example","https://b.example"]',
    BASELINE_VIEWS: '10',
    BASELINE_LIKES: '3',
    SERVICE_NAME: 'env-service',
  });

  const health = await worker.fetch(new Request(`${SITE}/api/health`), env);
  assert.deepEqual(await health.json(), { ok: true, db: 'ok', service: 'env-service' });

  const fromB = await worker.fetch(
    new Request(`${SITE}/api/page-stats`, {
      method: 'POST',
      headers: { origin: 'https://b.example', 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'env/demo', action: 'view' }),
    }),
    env,
  );
  assert.equal(fromB.status, 200);
  assert.deepEqual(await fromB.json(), { slug: 'env/demo', views: 11, likes: 3, liked: false });

  const commaSeparated = makeEnv({ ALLOWED_ORIGINS: 'https://a.example, https://b.example' });
  const fromComma = await worker.fetch(
    new Request(`${SITE}/api/page-stats`, {
      method: 'POST',
      headers: { origin: 'https://a.example', 'content-type': 'application/json' },
      body: JSON.stringify({ slug: 'env/comma', action: 'view' }),
    }),
    commaSeparated.env,
  );
  assert.equal(fromComma.status, 200);
  assert.deepEqual(await fromComma.json(), { slug: 'env/comma', views: 1, likes: 0, liked: false });
});
