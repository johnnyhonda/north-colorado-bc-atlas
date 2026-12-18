// AWS Lambda wrapper that runs worker/index.js unchanged: CloudFront sends /api/*, /photo/* and /sw.js
// here (through the function URL), and EventBridge calls it at 12:30 UTC for the nightly run, which
// Cloudflare's cron did. The Cloudflare pieces the worker uses are stood in for:
//   env.SCORE (KV)   -> objects under kv/ in the private data bucket (DATA_BUCKET)
//   caches.default   -> an in-memory cache per Lambda instance; CloudFront also caches by Cache-Control
//   env.ASSETS       -> files copied next to this one at build time (only sw.js is asked for)
//   env.VERSION.id   -> SITE_VERSION, a hash of the site's files set by each deploy
// env.RUN_KEY is left unset, so POST /api/run always answers 403: a manual run is `yarn nightly`,
// which invokes this function with AWS credentials.
import { readFile } from 'node:fs/promises';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import worker from '../../worker/index.js';

const s3 = new S3Client({});
const BUCKET = process.env.DATA_BUCKET;
const PREFIX = 'kv/';

const SCORE = {
  async get(key, type) {
    try {
      const r = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: PREFIX + key }));
      const text = await r.Body.transformToString();
      return type === 'json' ? JSON.parse(text) : text;
    } catch (e) {
      if (e.name === 'NoSuchKey') return null;
      throw e;
    }
  },
  async put(key, value) {
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: PREFIX + key, Body: String(value), ContentType: 'application/json' }));
  },
  async list({ prefix = '', cursor } = {}) {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: PREFIX + prefix, ContinuationToken: cursor || undefined }));
    return {
      keys: (r.Contents || []).map(o => ({ name: o.Key.slice(PREFIX.length) })),
      list_complete: !r.IsTruncated,
      cursor: r.NextContinuationToken,
    };
  },
};

// caches.default: answers kept for their Cache-Control max-age (at most a day), up to ~64 MB per instance
const CACHE_MAX_BYTES = 64 * 2 ** 20;
const cached = new Map();
let cachedBytes = 0;
const keyOf = req => typeof req === 'string' ? req : req.url;
globalThis.caches = {
  default: {
    async match(req) {
      const k = keyOf(req), e = cached.get(k);
      if (!e) return undefined;
      if (e.exp < Date.now()) { cached.delete(k); cachedBytes -= e.body.byteLength; return undefined; }
      return new Response(e.body, { status: e.status, headers: e.headers });
    },
    async put(req, res) {
      const cc = res.headers.get('cache-control') || '';
      const age = +(cc.match(/max-age=(\d+)/)?.[1] || 0);
      if (!age || /no-store|private/.test(cc)) return;
      const k = keyOf(req), body = new Uint8Array(await res.arrayBuffer());
      const old = cached.get(k);
      if (old) { cached.delete(k); cachedBytes -= old.body.byteLength; }
      cached.set(k, { body, status: res.status, headers: [...res.headers], exp: Date.now() + Math.min(age, 86400) * 1000 });
      cachedBytes += body.byteLength;
      for (const [ok, e] of cached) {   // oldest first
        if (cachedBytes <= CACHE_MAX_BYTES) break;
        cached.delete(ok); cachedBytes -= e.body.byteLength;
      }
    },
  },
};

const ASSETS = {
  async fetch(request) {
    const name = new URL(request.url).pathname.replace(/^\/+/, '');
    if (name !== 'sw.js') return new Response('Not found', { status: 404 });
    return new Response(await readFile(new URL(`./assets/${name}`, import.meta.url)), {
      headers: { 'content-type': 'text/javascript; charset=utf-8' },
    });
  },
};

const env = { SCORE, ASSETS, VERSION: { id: process.env.SITE_VERSION || 'aws' } };

const TEXT = /^(text\/|application\/(json|javascript|geo\+json|xml))/;

export const handler = async event => {
  // Nightly run: EventBridge's schedule, or `yarn nightly` ({ nightly: true })
  if (event.source === 'aws.events' || event.nightly) {
    const waits = [];
    await worker.scheduled(event, env, { waitUntil: p => waits.push(p) });
    const [report] = await Promise.all(waits);
    console.log('nightly', JSON.stringify(report));
    return report;
  }

  // Function URL request (payload 2.0), forwarded by CloudFront
  const method = event.requestContext?.http?.method || 'GET';
  const url = `https://${process.env.SITE_HOST}${event.rawPath || '/'}${event.rawQueryString ? `?${event.rawQueryString}` : ''}`;
  const res = await worker.fetch(new Request(url, { method: method === 'HEAD' ? 'GET' : method }), env, { waitUntil() {} });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = TEXT.test(res.headers.get('content-type') || '');
  return {
    statusCode: res.status,
    headers: Object.fromEntries(res.headers),
    body: text ? buf.toString('utf8') : buf.toString('base64'),
    isBase64Encoded: !text,
  };
};
