/**
 * Zero-dependency local demo server.
 * Usage: npm run demo  (Node >= 22.5 for node:sqlite)
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import worker from '../worker/index.js';
import { createSqliteD1 } from '../dev/sqlite-d1.js';

const schema = await readFile(new URL('../worker/schema.sql', import.meta.url), 'utf8');
const env = {
  DB: createSqliteD1(schema),
  BASELINE_VIEWS: process.env.BASELINE_VIEWS ?? '1024',
  BASELINE_LIKES: process.env.BASELINE_LIKES ?? '1024',
  SERVICE_NAME: 'page-engagement-demo',
};

const FILES = new Map([
  ['/', { file: new URL('./public/index.html', import.meta.url), type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: new URL('./public/index.html', import.meta.url), type: 'text/html; charset=utf-8' }],
  ['/guide.html', { file: new URL('./public/guide.html', import.meta.url), type: 'text/html; charset=utf-8' }],
  ['/client.js', { file: new URL('../src/client.js', import.meta.url), type: 'text/javascript; charset=utf-8' }],
]);

function toHeaders(nodeHeaders) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeHeaders)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  return headers;
}

function toWebRequest(req, url) {
  const init = { method: req.method, headers: toHeaders(req.headers) };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = Readable.toWeb(req);
    init.duplex = 'half';
  }
  return new Request(url, init);
}

async function sendWebResponse(res, webResponse) {
  const headers = {};
  webResponse.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(webResponse.status, headers);
  res.end(Buffer.from(await webResponse.arrayBuffer()));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname.startsWith('/api/')) {
      const webResponse = await worker.fetch(toWebRequest(req, url), env);
      await sendWebResponse(res, webResponse);
      return;
    }

    const entry = FILES.get(url.pathname);
    if (!entry) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const body = await readFile(entry.file);
    res.writeHead(200, { 'content-type': entry.type, 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) {
    console.error(error);
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error');
  }
});

const port = Number(process.env.PORT || 4399);
server.listen(port, '127.0.0.1', () => {
  console.log(`astro-page-engagement demo: http://127.0.0.1:${port}`);
  console.log(`health: http://127.0.0.1:${port}/api/health`);
});

export { server };
