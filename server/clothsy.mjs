// Clothsy AI try-on client — SERVER SIDE ONLY.
// The API key lives in the CLOTHSY_API_KEY environment variable and is
// never sent to the browser. Docs: https://clothsyai.fabricvton.com/docs/api
//   POST /images   multipart file -> { id, expiresAt }   (free, id valid 24h)
//   POST /tryons   JSON + Idempotency-Key -> 202 { id, status:"pending", pollUrl }
//   GET  /tryons/{id} -> { id, status: pending|success|failed, resultUrl, message? }
//   GET  /account  -> credits left
// One finished try-on costs 1 credit; failed try-ons are refunded.
// Rate limit: 12 try-on starts / minute / account.

// Allowlist: a poisoned CLOTHSY_BASE_URL must not exfiltrate the API key.
const BASE = (() => {
  const raw = process.env.CLOTHSY_BASE_URL || 'https://api.clothsyai.fabricvton.com/api/v1';
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.hostname !== 'api.clothsyai.fabricvton.com')
    throw new Error('CLOTHSY_BASE_URL host not allowlisted');
  return raw.replace(/\/$/, '');
})();

export function clothsyMode() {
  return process.env.CLOTHSY_API_KEY ? 'live' : 'mock';
}

export class ClothsyError extends Error {
  constructor(status, code, message) {
    super(message || code || 'Clothsy API error');
    this.status = status; this.code = code;
  }
}

async function call(path, init = {}) {
  const key = process.env.CLOTHSY_API_KEY;
  if (!key) throw new ClothsyError(503, 'NO_API_KEY', 'CLOTHSY_API_KEY is not set on the server');
  const res = await fetch(BASE + path, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, ...(init.headers || {}) },
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ClothsyError(res.status, String(body.code || body.error || 'CLOTHSY_ERROR').slice(0, 64), typeof body.message === 'string' ? body.message.slice(0, 300) : undefined);
  return body;
}

/** Upload a JPEG/PNG buffer; returns the img_… id (valid 24h). Free. */
export async function uploadImage(buffer, contentType) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }),
              contentType === 'image/png' ? 'photo.png' : 'photo.jpg');
  const body = await call('/images', { method: 'POST', body: form });
  if (typeof body.id !== 'string' || !body.id) throw new ClothsyError(502, 'BAD_UPSTREAM', 'Clothsy upload returned no image id');
  return body.id;
}

/**
 * Start a try-on. person/garment each take { imageId } or { imageUrl }.
 * consent must be true (adult in photo agreed; caller has image rights).
 */
export async function createTryOn({ person, garment, title, consent, idempotencyKey }) {
  const payload = { title: (title || '').slice(0, 120), consent: consent === true };
  if (person.imageId) payload.personImageId = person.imageId; else payload.personImageUrl = person.imageUrl;
  if (garment.imageId) payload.garmentImageId = garment.imageId; else payload.garmentImageUrl = garment.imageUrl;
  const body = await call('/tryons', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
  if (typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(body.id))
    throw new ClothsyError(502, 'BAD_UPSTREAM', 'Clothsy try-on returned no usable job id');
  return body;
}

export async function getTryOn(id) {
  return call(`/tryons/${encodeURIComponent(id)}`);
}

export async function credits() {
  const body = await call('/account');
  const n = body.credits ?? body.balance;
  return typeof n === 'number' ? n : null; // never proxy the raw account object
}
