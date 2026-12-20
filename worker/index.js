/**
 * astro-page-engagement server
 *
 * A dependency-free Cloudflare Worker / Pages `_worker.js` handler that stores
 * cookieless page views and likes in Cloudflare D1.
 *
 * - POST {apiPath}  { slug, action: "view"|"like"|"unlike", visitorId? }
 * - GET/HEAD {healthPath}
 * - scheduled()     snapshots D1 to a KV namespace (optional)
 */

const DEFAULT_API_PATH = '/api/page-stats';
const DEFAULT_HEALTH_PATH = '/api/health';
const DEFAULT_BACKUP_PREFIX = 'page-engagement:backup:';
const DEFAULT_RETENTION_SECONDS = 90 * 24 * 60 * 60;
const MAX_BODY_BYTES = 2048;
const SLUG_RE = /^\/?[A-Za-z0-9][A-Za-z0-9/_-]{0,119}$/;
const VISITOR_RE = /^[A-Za-z0-9-]{8,64}$/;

const STATS_SQL = `
  SELECT
    s.views,
    s.likes_base + (
      SELECT COUNT(*) FROM page_likes l WHERE l.slug = s.slug
    ) AS likes,
    EXISTS(
      SELECT 1 FROM page_likes l WHERE l.slug = s.slug AND l.visitor_id = ?2
    ) AS liked
  FROM page_stats s
  WHERE s.slug = ?1
`;

function parseNonNegativeInt(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return fallback;
  return Math.trunc(number);
}

function parseAllowedOrigins(value) {
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === 'string' && item.length > 0);
  }
  if (typeof value !== 'string' || value.trim() === '') return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((item) => typeof item === 'string' && item.length > 0);
      }
    } catch {
      return [];
    }
  }
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeConfig(options = {}) {
  return {
    apiPath: typeof options.apiPath === 'string' && options.apiPath.startsWith('/')
      ? options.apiPath
      : DEFAULT_API_PATH,
    healthPath: typeof options.healthPath === 'string' && options.healthPath.startsWith('/')
      ? options.healthPath
      : DEFAULT_HEALTH_PATH,
    dbBinding: typeof options.dbBinding === 'string' && options.dbBinding ? options.dbBinding : 'DB',
    kvBinding: typeof options.kvBinding === 'string' && options.kvBinding ? options.kvBinding : 'ENGAGEMENT_KV',
    assetsBinding: typeof options.assetsBinding === 'string' && options.assetsBinding ? options.assetsBinding : 'ASSETS',
    baselineViews: parseNonNegativeInt(options.baselineViews, 0),
    baselineLikes: parseNonNegativeInt(options.baselineLikes, 0),
    allowedOrigins: new Set(parseAllowedOrigins(options.allowedOrigins)),
    allowSameOrigin: options.allowSameOrigin !== false,
    backupPrefix: typeof options.backupPrefix === 'string' && options.backupPrefix
      ? options.backupPrefix
      : DEFAULT_BACKUP_PREFIX,
    backupRetentionSeconds: Math.max(
      60,
      parseNonNegativeInt(options.backupRetentionSeconds, DEFAULT_RETENTION_SECONDS),
    ),
    serviceName: typeof options.serviceName === 'string' && options.serviceName
      ? options.serviceName
      : 'page-engagement',
  };
}

function configFromEnv(env = {}) {
  return normalizeConfig({
    allowedOrigins: env.ALLOWED_ORIGINS,
    baselineViews: env.BASELINE_VIEWS,
    baselineLikes: env.BASELINE_LIKES,
    backupPrefix: env.BACKUP_PREFIX,
    backupRetentionSeconds:
      env.BACKUP_RETENTION_DAYS !== undefined
        ? parseNonNegativeInt(env.BACKUP_RETENTION_DAYS, 90) * 24 * 60 * 60
        : undefined,
    serviceName: env.SERVICE_NAME,
  });
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function corsHeaders(request, config) {
  const origin = request.headers.get('origin');
  if (!origin) return { ok: true, headers: { vary: 'Origin' } };

  let sameOrigin = false;
  try {
    sameOrigin = config.allowSameOrigin && origin === new URL(request.url).origin;
  } catch {
    sameOrigin = false;
  }
  if (!sameOrigin && !config.allowedOrigins.has(origin)) {
    return { ok: false, headers: { vary: 'Origin' } };
  }
  return {
    ok: true,
    headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      vary: 'Origin',
    },
  };
}

async function readStats(db, slug, visitorId, config) {
  const row = await db.prepare(STATS_SQL).bind(slug, visitorId).first();
  if (!row) {
    return {
      slug,
      views: config.baselineViews,
      likes: config.baselineLikes,
      liked: false,
    };
  }
  return {
    slug,
    views: Number(row.views),
    likes: Number(row.likes),
    liked: Boolean(row.liked),
  };
}

async function handleStats(request, env, config, cors) {
  const length = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return jsonResponse({ error: 'payload_too_large' }, 413, cors);
  }

  let raw;
  try {
    raw = await request.text();
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400, cors);
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return jsonResponse({ error: 'payload_too_large' }, 413, cors);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400, cors);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'invalid_body' }, 400, cors);
  }

  const { slug, action, visitorId } = body;
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    return jsonResponse({ error: 'invalid_slug' }, 400, cors);
  }
  if (action !== 'view' && action !== 'like' && action !== 'unlike') {
    return jsonResponse({ error: 'invalid_action' }, 400, cors);
  }
  const hasVisitor = typeof visitorId === 'string' && VISITOR_RE.test(visitorId);
  if ((action === 'like' || action === 'unlike') && !hasVisitor) {
    return jsonResponse({ error: 'invalid_visitor' }, 400, cors);
  }

  const db = env[config.dbBinding];
  if (!db) return jsonResponse({ error: 'stats_unavailable' }, 503, cors);

  try {
    if (action === 'view') {
      await db
        .prepare(
          `INSERT INTO page_stats (slug, views, likes_base)
           VALUES (?1, ?2, ?3)
           ON CONFLICT(slug) DO UPDATE SET views = views + 1`,
        )
        .bind(slug, config.baselineViews + 1, config.baselineLikes)
        .run();
    } else if (action === 'like') {
      await db.batch([
        db
          .prepare(
            `INSERT INTO page_stats (slug, views, likes_base)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(slug) DO NOTHING`,
          )
          .bind(slug, config.baselineViews, config.baselineLikes),
        db
          .prepare(`INSERT OR IGNORE INTO page_likes (slug, visitor_id) VALUES (?1, ?2)`)
          .bind(slug, visitorId),
      ]);
    } else {
      await db
        .prepare(`DELETE FROM page_likes WHERE slug = ?1 AND visitor_id = ?2`)
        .bind(slug, visitorId)
        .run();
    }

    const result = await readStats(db, slug, hasVisitor ? visitorId : '', config);
    return jsonResponse(result, 200, cors);
  } catch (error) {
    console.error('page stats failed', error);
    return jsonResponse({ error: 'stats_unavailable' }, 503, cors);
  }
}

async function handleHealth(env, method, config) {
  try {
    const db = env[config.dbBinding];
    if (!db) throw new Error(`${config.dbBinding} binding missing`);
    await db.prepare('SELECT 1 AS ok').first();
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
    }
    return jsonResponse({ ok: true, db: 'ok', service: config.serviceName });
  } catch (error) {
    console.error('health check failed', error);
    return jsonResponse({ ok: false, db: 'unavailable' }, 503);
  }
}

async function handleScheduled(event, env, config) {
  const db = env[config.dbBinding];
  if (!db) throw new Error(`${config.dbBinding} binding missing`);
  const kv = env[config.kvBinding];
  if (!kv) throw new Error(`${config.kvBinding} binding missing`);

  const [stats, likes] = await Promise.all([
    db.prepare('SELECT slug, views, likes_base FROM page_stats ORDER BY slug').all(),
    db.prepare('SELECT slug, visitor_id FROM page_likes ORDER BY slug, visitor_id').all(),
  ]);
  const scheduledAt = new Date(event?.scheduledTime || Date.now());
  const snapshot = JSON.stringify({
    generatedAt: scheduledAt.toISOString(),
    baseline: { views: config.baselineViews, likes: config.baselineLikes },
    stats: stats.results || [],
    likes: likes.results || [],
  });

  const day = scheduledAt.toISOString().slice(0, 10);
  await Promise.all([
    kv.put(`${config.backupPrefix}${day}`, snapshot, {
      expirationTtl: config.backupRetentionSeconds,
    }),
    kv.put(`${config.backupPrefix}latest`, snapshot),
  ]);

  if (env.HEALTHCHECKS_PING_URL) {
    try {
      const response = await fetch(env.HEALTHCHECKS_PING_URL, { method: 'GET' });
      if (!response.ok) console.error(`healthchecks ping failed: HTTP ${response.status}`);
    } catch (error) {
      console.error('healthchecks ping failed', error);
    }
  }
}

async function handleFetch(request, env, config) {
  const url = new URL(request.url);

  if (url.pathname === config.healthPath) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, HEAD' });
    }
    return handleHealth(env, request.method, config);
  }

  if (url.pathname === config.apiPath) {
    const cors = corsHeaders(request, config);
    if (!cors.ok) return jsonResponse({ error: 'origin_not_allowed' }, 403, cors.headers);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors.headers });
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'method_not_allowed' }, 405, { ...cors.headers, Allow: 'POST' });
    }
    return handleStats(request, env, config, cors.headers);
  }

  if (url.pathname.startsWith('/api/')) {
    return jsonResponse({ error: 'not_found' }, 404);
  }

  const assets = env[config.assetsBinding];
  if (assets && typeof assets.fetch === 'function') return assets.fetch(request);
  return new Response('Not Found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

/**
 * Create a configurable worker object for Pages `_worker.js` or Workers.
 */
export function createWorker(options = {}) {
  const config = normalizeConfig(options);
  return {
    async fetch(request, env = {}) {
      return handleFetch(request, env, config);
    },
    async scheduled(event, env = {}) {
      return handleScheduled(event, env, config);
    },
  };
}

/**
 * Default entry point. Configuration is read from environment variables:
 * ALLOWED_ORIGINS, BASELINE_VIEWS, BASELINE_LIKES, BACKUP_PREFIX,
 * BACKUP_RETENTION_DAYS, SERVICE_NAME.
 */
export default {
  async fetch(request, env = {}) {
    return handleFetch(request, env, configFromEnv(env));
  },
  async scheduled(event, env = {}) {
    return handleScheduled(event, env, configFromEnv(env));
  },
};
