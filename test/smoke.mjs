// Smoke test: boots the server in MOCK mode (no key) on a spare port and
// exercises health, static serving, consent/size/type gates, mock try-on
// lifecycle, and path traversal. Run: npm test
import { spawn } from 'node:child_process';

const PORT = 4187, BASE = `http://localhost:${PORT}`;
const env = { ...process.env, PORT: String(PORT) };
delete env.CLOTHSY_API_KEY;
const srv = spawn('node', ['server/server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(cond ? 'PASS' : 'FAIL', name, extra); };
const wait = ms => new Promise(r => setTimeout(r, ms));

// 1x1 JPEG (valid magic bytes, tiny)
const JPEG_1PX = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';

try {
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await wait(100); }

  const health = await (await fetch(BASE + '/api/health')).json();
  ok('health: mock mode, 6 listings', health.ok && health.mode === 'mock' && health.listings === 6, JSON.stringify(health));

  const home = await fetch(BASE + '/');
  ok('index served', home.ok && (await home.text()).includes('ReTry'));
  const traversal = await fetch(BASE + '/../server/server.mjs');
  ok('path traversal blocked', traversal.status === 404, 'status=' + traversal.status);
  const credits = await (await fetch(BASE + '/api/credits')).json();
  ok('credits in mock mode = null (no fake number)', credits.mode === 'mock' && credits.credits === null);

  const post = body => fetch(BASE + '/api/tryon', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const base = { listingId: 'rt-001', personImage: JPEG_1PX, garmentImage: JPEG_1PX, consent: true, adultConfirmed: true, requestId: 'smoke-req-0001' };

  let r = await post({ ...base, consent: false });
  ok('consent gate 422', r.status === 422 && (await r.json()).code === 'CONSENT_REQUIRED');
  r = await post({ ...base, listingId: 'nope' });
  ok('unknown listing 404', r.status === 404);
  r = await post({ ...base, requestId: 'x' });
  ok('bad requestId 400 (idempotency key shape)', r.status === 400);
  r = await post({ ...base, personImage: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' });
  ok('non-JPEG/PNG rejected', r.status === 400);
  r = await post({ ...base, garmentImage: undefined });
  ok('seed listing without garment photo -> clear 422', r.status === 422 && (await r.json()).code === 'GARMENT_PHOTO_NEEDED');

  r = await post(base);
  const job = await r.json();
  ok('mock try-on starts 202 pending', r.status === 202 && job.status === 'pending' && job.mode === 'mock', JSON.stringify(job));
  let poll = await (await fetch(BASE + '/api/tryon/' + job.id)).json();
  ok('mock poll pending first', poll.status === 'pending');
  await wait(2700);
  poll = await (await fetch(BASE + '/api/tryon/' + job.id)).json();
  ok('mock poll success, resultUrl null (no fabricated render)', poll.status === 'success' && poll.resultUrl === null);

  r = await fetch(BASE + '/api/tryon', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'null' });
  ok('null JSON body -> 400 not 500', r.status === 400, 'status=' + r.status);
  r = await fetch(BASE + '/api/tryon/%E0%A4%A');
  ok('malformed poll id -> 400 not 500', r.status === 400, 'status=' + r.status);
  r = await fetch(BASE + '/../public2/secret.txt');
  ok('sibling-prefix traversal blocked', r.status === 404, 'status=' + r.status);
  const home2 = await fetch(BASE + '/');
  ok('CSP + nosniff headers present', (home2.headers.get('content-security-policy') || '').includes("default-src 'self'")
    && home2.headers.get('x-content-type-options') === 'nosniff');

  r = await fetch(BASE + '/api/health', { method: 'POST' });
  ok('health rejects non-GET', r.status === 405, 'status=' + r.status);
  const keyLeak = JSON.stringify(health) + JSON.stringify(job);
  ok('no API key material in responses', !keyLeak.includes('clothsy_live'));
} finally {
  srv.kill();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
