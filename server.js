#!/usr/bin/env node
/**
 * imagen — image generation webapp server.
 *
 * Serves a polished static frontend and wires image generation to two providers:
 *   1. cli-proxy — an OpenAI-compatible endpoint (image generations / edits).
 *   2. Sogni AI  — the Sogni Supernet via @sogni-ai/sogni-client.
 * API keys stay on the server.
 *
 * Config (from .env or environment):
 *   CLI_PROXY_API_KEY  — bearer token for the cli-proxy
 *   SOGNI_API_KEY      — Sogni AI key
 *   PROXY_BASE         — optional, default http://192.168.1.3:8317
 *   PORT               — optional, default 4000
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = parseInt(process.env.PORT || '4000', 10);
const PROXY_BASE = process.env.PROXY_BASE || 'http://192.168.1.3:8317';

// --- load .env (no external deps) ---
function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadEnv();

const API_KEY = process.env.CLI_PROXY_API_KEY;
const SOGNI_API_KEY = process.env.SOGNI_API_KEY;
if (!API_KEY && !SOGNI_API_KEY) {
  console.error('Missing CLI_PROXY_API_KEY / SOGNI_API_KEY in .env — cannot start.');
  process.exit(1);
}

// Models we know are image-capable, plus heuristics for discovering new ones.
const KNOWN_IMAGE_MODELS = new Set([
  'gpt-image-2',
  'gpt-image-1.5',
  'grok-imagine-image',
  'grok-imagine-image-quality',
  'gemini-3.1-flash-image',
]);
const imageLike = (id) =>
  KNOWN_IMAGE_MODELS.has(id) ||
  /image|imagine|flux|sdxl|sd\d|dall/i.test(id);

// --- Sogni AI provider (via @sogni-ai/sogni-client) ---
const SOGNI_MODEL_PRIORITY = [
  'gpt-image-2',
  'z_image_turbo_bf16',
  'z_image_bf16',
  'flux2_dev_fp8',
  'flux1-schnell-fp8',
  'qwen_image_edit_2511_fp8',
  'qwen_image_2512_fp8',
  'krea2_turbo_fp8_scaled',
  'chroma1-hd_fp8_scaled',
  'one_obsession_v22_fp16',
];

let sogniClientPromise = null;
let sogniModelsCache = null;
let sogniModelsCacheAt = 0;

function getSogniClient() {
  if (!SOGNI_API_KEY) return Promise.reject(new Error('SOGNI_API_KEY is not set'));
  if (!sogniClientPromise) {
    const { SogniClient } = require('@sogni-ai/sogni-client');
    sogniClientPromise = SogniClient.createInstance({
      appId: 'imagen-webapp',
      network: 'fast',
      apiKey: SOGNI_API_KEY,
    });
    // If auth fails, reset so a later request can retry.
    sogniClientPromise.catch(() => {
      sogniClientPromise = null;
    });
  }
  return sogniClientPromise;
}

async function getSogniImageModels() {
  if (sogniModelsCache && Date.now() - sogniModelsCacheAt < 5 * 60 * 1000) {
    return sogniModelsCache;
  }
  const sogni = await getSogniClient();
  const all = await sogni.projects.waitForModels();
  const image = all.filter((m) => (m.media || '').toLowerCase() === 'image');
  const byId = new Map(image.map((m) => [m.id, m]));
  // Curated priority first, then popular workers, cap at ~14.
  const curated = [];
  for (const id of SOGNI_MODEL_PRIORITY) {
    const m = byId.get(id);
    if (m && !curated.some((x) => x.id === id)) curated.push({ id, name: m.name, workers: m.workerCount });
  }
  const sorted = image.slice().sort((a, b) => (b.workerCount || 0) - (a.workerCount || 0));
  for (const m of sorted) {
    if (curated.length >= 14) break;
    if (!curated.some((x) => x.id === m.id)) curated.push({ id: m.id, name: m.name, workers: m.workerCount });
  }
  sogniModelsCache = curated;
  sogniModelsCacheAt = Date.now();
  return curated;
}

// Convert a size token like "1024x1536" into width/height.
function parseSize(size, fallbackW = 1024, fallbackH = 1024) {
  const m = /^(\d{2,4})x(\d{2,4})$/.exec(String(size || ''));
  if (!m) return { width: fallbackW, height: fallbackH };
  return { width: parseInt(m[1], 10), height: parseInt(m[2], 10) };
}

function base64ToBuffer(dataUri) {
  const comma = String(dataUri).indexOf(',');
  const b64 = comma === -1 ? String(dataUri) : String(dataUri).slice(comma + 1);
  return Buffer.from(b64, 'base64');
}

async function sogniGenerate(payload) {
  const sogni = await getSogniClient();
  const { model, prompt, n = 1, size, contextImages } = payload;
  const { width, height } = parseSize(size);
  const params = {
    type: 'image',
    modelId: model,
    positivePrompt: prompt,
    numberOfMedia: Math.min(Math.max(parseInt(n, 10) || 1, 1), 4),
    width,
    height,
    tokenType: 'spark',
  };
  if (Array.isArray(contextImages) && contextImages.length) {
    params.contextImages = contextImages.map(base64ToBuffer);
  }
  const project = await sogni.projects.create(params);
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Sogni generation timed out')), 180000)
  );
  const urls = await Promise.race([project.waitForCompletion(), timeout]);
  return (urls || []).map((url) => ({ url }));
}

// --- helpers ---
function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

async function proxyFetch(pathname, init) {
  const res = await fetch(`${PROXY_BASE}${pathname}`, init);
  let body;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

// --- routes ---
async function handleApi(req, res, url) {
  // GET /api/sogni/models — curated Sogni image models
  if (req.method === 'GET' && url.pathname === '/api/sogni/models') {
    try {
      const models = await getSogniImageModels();
      return json(res, 200, { models });
    } catch (err) {
      console.error('sogni models failed:', err.message);
      return json(res, 502, { error: err.message });
    }
  }

  // POST /api/sogni/generate — create a Sogni project and wait for completion
  if (req.method === 'POST' && url.pathname === '/api/sogni/generate') {
    let payload;
    try {
      const buf = await readBody(req, 60 * 1024 * 1024);
      payload = JSON.parse(buf.toString('utf8') || '{}');
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' });
    }
    if (!payload.model) return json(res, 400, { error: 'model is required' });
    if (!payload.prompt) return json(res, 400, { error: 'prompt is required' });
    try {
      const data = await sogniGenerate(payload);
      return json(res, 200, { data });
    } catch (err) {
      console.error('sogni generate failed:', err.message);
      return json(res, 502, { error: err.message });
    }
  }

  // GET /api/models — dynamic list of image-capable models
  if (req.method === 'GET' && url.pathname === '/api/models') {
    let remote = [];
    try {
      const { status, body } = await proxyFetch('/v1/models', {
        headers: { Authorization: `Bearer ${API_KEY}` },
      });
      if (status === 200 && Array.isArray(body?.data)) {
        remote = body.data.map((m) => m.id);
      }
    } catch (err) {
      console.error('models fetch failed:', err.message);
    }
    const seen = new Set();
    const models = [];
    for (const id of [...remote, ...KNOWN_IMAGE_MODELS]) {
      if (imageLike(id) && !seen.has(id)) {
        seen.add(id);
        models.push(id);
      }
    }
    return json(res, 200, { models });
  }

  // POST /api/edit — forward raw multipart body (images + prompt) to the proxy.
  // The client builds the FormData; we just relay it with the bearer token.
  if (req.method === 'POST' && url.pathname === '/api/edit') {
    const contentType = req.headers['content-type'] || '';
    if (!/multipart\/form-data/i.test(contentType)) {
      return json(res, 400, { error: 'Expected multipart/form-data' });
    }
    let raw;
    try {
      raw = await readBody(req, 60 * 1024 * 1024);
    } catch (err) {
      return json(res, 413, { error: err.message });
    }
    let upstream;
    try {
      upstream = await proxyFetch('/v1/images/edits', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          'Content-Type': contentType,
        },
        body: raw,
      });
    } catch (err) {
      console.error('edit failed:', err.message);
      return json(res, 502, { error: 'Could not reach image proxy' });
    }
    return json(res, upstream.status, upstream.body);
  }

  // POST /api/generate — forward to the proxy
  if (req.method === 'POST' && url.pathname === '/api/generate') {
    let payload;
    try {
      const buf = await readBody(req, 5 * 1024 * 1024);
      payload = JSON.parse(buf.toString('utf8') || '{}');
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' });
    }
    const { model, prompt, n = 1, size = '1024x1024', background = 'auto' } = payload;
    if (!model) return json(res, 400, { error: 'model is required' });
    if (!prompt) return json(res, 400, { error: 'prompt is required' });

    const body = {
      model,
      prompt,
      n: Math.min(Math.max(parseInt(n, 10) || 1, 1), 4),
      size,
      ...(background && background !== 'auto' ? { background } : {}),
    };

    let upstream;
    try {
      upstream = await proxyFetch('/v1/images/generations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      console.error('generate failed:', err.message);
      return json(res, 502, { error: 'Could not reach image proxy' });
    }
    return json(res, upstream.status, upstream.body);
  }

  return json(res, 404, { error: 'Not found' });
}

function serveStatic(res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    return handleApi(req, res, url);
  }
  return serveStatic(res, url);
});

server.listen(PORT, () => {
  console.log(`imagen running → http://localhost:${PORT}`);
  console.log(`proxy: ${PROXY_BASE}`);
});
