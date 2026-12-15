// ReTry server — zero dependencies, Node 18+.
// Serves public/ and proxies try-ons so CLOTHSY_API_KEY stays server-side.
//   CLOTHSY_API_KEY=clothsy_live_… node server/server.mjs
// Without a key it runs in clearly-labelled MOCK mode (no Clothsy call,
// no fabricated render: the UI shows a labelled composite placeholder).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LISTINGS } from '../public/data.js';
import { clothsyMode, uploadImage, createTryOn, getTryOn, credits, ClothsyError } from './clothsy.mjs';

// Minimal .env loader (KEY=VALUE lines); real env vars win. Never logs values.
try {
  const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env file: fine */ }

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = Number(process.env.PORT || 4173);
const MAX_IMAGE = 4 * 1024 * 1024; // Clothsy limit per image
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };

// --- tiny per-IP rate limit on try-on starts (protects the 100-credit pool) ---
const starts = new Map();
function rateLimited(ip) {
  const now = Date.now();
  if (starts.size > 1000) for (const [k, v] of starts) if (!v.some(t => now - t < 60_000)) starts.delete(k);
  const hits = (starts.get(ip) || []).filter(t => now - t < 60_000);
  if (hits.length >= 6) return true;
  hits.push(now); starts.set(ip, hits); return false;
}

// --- mock try-ons (only when no API key): pending -> success after ~2.5s ---
const mockJobs = new Map();
let creditsCache = null;

function send(res, status, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" });
  res.end(data);
}
function readJson(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0, settled = false;
    const fail = e => { if (!settled) { settled = true; chunks.length = 0; reject(e); } };
    req.on('data', c => { if (settled) return; size += c.length;
      if (size > limit) fail(new ClothsyError(413, 'BODY_TOO_LARGE', 'Request body too large')); else chunks.push(c); });
    req.on('end', () => { if (settled) return; settled = true;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new ClothsyError(400, 'BAD_JSON', 'Body must be JSON')); } });
    req.on('error', reject);
  });
}
/** Validate a data: URL image (JPEG/PNG magic bytes, <=4MB). Returns {buffer, contentType}. */
function parseImage(dataUrl, field) {
  const m = typeof dataUrl === 'string' && dataUrl.match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new ClothsyError(400, 'UNSUPPORTED_IMAGE', `${field} must be a JPEG or PNG photo`);
  const buffer = Buffer.from(m[2], 'base64');
  if (buffer.length > MAX_IMAGE) throw new ClothsyError(413, 'IMAGE_TOO_LARGE', `${field} is over 4 MB — resize to about 1600 px`);
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  if ((m[1] === 'image/jpeg') !== isJpeg || (m[1] === 'image/png') !== isPng)
    throw new ClothsyError(400, 'UNSUPPORTED_IMAGE', `${field} content does not match its type`);
  return { buffer, contentType: m[1] };
}

async function startTryOn(req, res) {
  const body = await readJson(req);
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return send(res, 400, { code: 'BAD_JSON', message: 'Body must be a JSON object.' });
  // Consent gate: adult in the photo agreed to the try-on (Clothsy requires it too).
  if (body.consent !== true || body.adultConfirmed !== true)
    return send(res, 422, { code: 'CONSENT_REQUIRED', message: 'Confirm the photo shows an adult who agreed to this try-on.' });
  const listing = LISTINGS.find(l => l.id === body.listingId);
  if (!listing) return send(res, 404, { code: 'NO_LISTING', message: 'Unknown listing.' });
  const requestId = String(body.requestId || '');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(requestId))
    return send(res, 400, { code: 'BAD_REQUEST_ID', message: 'requestId must be 8–128 chars of [A-Za-z0-9_-].' });
  const person = parseImage(body.personImage, 'personImage');
  // Garment: hosted URL on the listing, or a seller/buyer-uploaded garment photo.
  let garment = null;
  if (listing.garmentImageUrl) {
    // Only ever hand Clothsy an HTTPS garment URL (listing data is seller input in production).
    let gu; try { gu = new URL(listing.garmentImageUrl); } catch { gu = null; }
    if (!gu || gu.protocol !== 'https:')
      return send(res, 422, { code: 'BAD_GARMENT_URL', message: 'Listing garment photo URL must be HTTPS.' });
    garment = { imageUrl: listing.garmentImageUrl };
  }
  else if (body.garmentImage) garment = { upload: parseImage(body.garmentImage, 'garmentImage') };
  else return send(res, 422, { code: 'GARMENT_PHOTO_NEEDED', message: 'This seed listing has no hosted garment photo yet — add one to run a live try-on.' });

  // Rate-limit only validated starts, so bad uploads don't burn the quota.
  if (rateLimited(req.socket.remoteAddress || 'local'))
    return send(res, 429, { code: 'RATE_LIMITED', message: 'Too many try-ons this minute — wait a moment.' });
  if (clothsyMode() === 'mock') {
    for (const [k, t] of mockJobs) if (Date.now() - t > 600_000) mockJobs.delete(k);
    const id = 'mock_' + requestId;
    if (!mockJobs.has(id)) mockJobs.set(id, Date.now());
    return send(res, 202, { id, status: 'pending', mode: 'mock' });
  }
  const personImageId = await uploadImage(person.buffer, person.contentType);
  const garmentRef = garment.upload
    ? { imageId: await uploadImage(garment.upload.buffer, garment.upload.contentType) }
    : garment;
  const job = await createTryOn({
    person: { imageId: personImageId }, garment: garmentRef,
    title: listing.title, consent: true, idempotencyKey: requestId,
  });
  return send(res, 202, { id: job.id, status: job.status || 'pending', mode: 'live' });
}

async function pollTryOn(res, id) {
  if (id.startsWith('mock_')) {
    const started = mockJobs.get(id);
    if (!started) return send(res, 404, { code: 'NO_JOB', message: 'Unknown try-on.' });
    const done = Date.now() - started > 2500;
    return send(res, 200, { id, status: done ? 'success' : 'pending', mode: 'mock', resultUrl: null });
  }
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) return send(res, 400, { code: 'BAD_ID', message: 'Bad try-on id.' });
  const job = await getTryOn(id);
  const resultUrl = typeof job.resultUrl === 'string' && job.resultUrl.startsWith('https://') ? job.resultUrl : null;
  return send(res, 200, { id: job.id, status: job.status, mode: 'live', resultUrl, message: typeof job.message === 'string' ? job.message.slice(0, 300) : null });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if ((url.pathname === '/api/health' || url.pathname === '/api/credits') && req.method !== 'GET')
      return send(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'GET only.' });
    if (url.pathname === '/api/health')
      return send(res, 200, { ok: true, mode: clothsyMode(), listings: LISTINGS.length });
    if (url.pathname === '/api/credits') {
      if (clothsyMode() === 'mock') return send(res, 200, { mode: 'mock', credits: null });
      // Cache 30s: unauthenticated endpoint must not proxy upstream per hit.
      if (!creditsCache || Date.now() - creditsCache.at > 30_000)
        creditsCache = { at: Date.now(), value: await credits() };
      return send(res, 200, { mode: 'live', credits: creditsCache.value });
    }
    if (url.pathname === '/api/tryon' && req.method === 'POST') return await startTryOn(req, res);
    const poll = url.pathname.match(/^\/api\/tryon\/(.+)$/);
    if (poll && req.method === 'GET') {
      let pollId; try { pollId = decodeURIComponent(poll[1]); }
      catch { return send(res, 400, { code: 'BAD_ID', message: 'Bad try-on id.' }); }
      return await pollTryOn(res, pollId);
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { code: 'NOT_FOUND', message: 'No such endpoint.' });

    // static files (path-traversal safe)
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return send(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'GET only.' });
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.normalize(path.join(ROOT, rel));
    // ROOT + sep, not bare ROOT: a sibling like public2/ shares the prefix.
    // realpath too: a symlink inside public/ must not escape ROOT.
    let real = null;
    try { real = fs.realpathSync(file); } catch { /* missing -> 404 below */ }
    const realRoot = fs.realpathSync(ROOT);
    if (rel.includes('\0') || !(file === ROOT || file.startsWith(ROOT + path.sep)) || !real || !(real === realRoot || real.startsWith(realRoot + path.sep)) || fs.statSync(real).isDirectory())
      return send(res, 404, 'Not found', 'text/plain');
    return send(res, 200, req.method === 'HEAD' ? '' : fs.readFileSync(real), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (err) {
    if (err instanceof ClothsyError) return send(res, err.status, { code: err.code, message: err.message });
    console.error(err);
    return send(res, 500, { code: 'INTERNAL_ERROR', message: 'Something went wrong — try again.' });
  }
});

server.listen(PORT, () => {
  console.log(`ReTry on http://localhost:${PORT}  (Clothsy mode: ${clothsyMode()})`);
});
