import { LISTINGS } from './data.js';

const $ = id => document.getElementById(id);
let shortlist; try { shortlist = new Set(JSON.parse(localStorage.getItem('retry_shortlist') || '[]')); }
catch { shortlist = new Set(); }
const esc = v => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let mode = 'mock';

// ---------- fit scoring: garment measurements vs body profile ----------
function profile() {
  const clamp=(v,d)=>Math.min(160,Math.max(40,+v||d));
  return { chest: clamp($('pfChest').value,96), waist: clamp($('pfWaist').value,80), fit: $('pfFit').value };
}
const EASE = { close: 4, regular: 10, relaxed: 18 }; // cm of wearing ease the shopper likes
function fitScore(listing, p = profile()) {
  const m = listing.measurementsCm, notes = [];
  let score = 100, parts = 0;
  for (const key of ['chest', 'waist']) {
    if (!m[key] || !p[key]) continue;
    const ease = m[key] - p[key], want = EASE[p.fit];
    const off = ease - want;
    score -= Math.min(45, Math.abs(off) * 2.2); parts++;
    notes.push(ease < 0 ? `${key}: ${-ease} cm smaller than you — will not close`
      : off < -6 ? `${key}: snug (${ease} cm ease)`
      : off > 10 ? `${key}: roomy (${ease} cm ease) — drape, or tailor`
      : `${key}: ${ease} cm ease, right in your ${p.fit} zone`);
  }
  if (!parts) return { score: 50, notes: ['No chest/waist measurement on this piece — ask the seller'] };
  return { score: Math.max(5, Math.min(99, Math.round(score))), notes };
}
const fitColor = s => s >= 80 ? 'var(--accent2)' : s >= 60 ? 'var(--accent)' : 'var(--bad)';

// ---------- garment artwork (seed pieces have no hosted photo yet) ----------
function art(listing) {
  const h = listing.hue;
  const stripes = listing.pattern === 'stripe'
    ? Array.from({ length: 7 }, (_, i) => `<rect x="18" y="${22 + i * 13}" width="60" height="6" fill="hsl(${h} 45% 78%)"/>`).join('')
    : '';
  return `<div class="art" style="background:linear-gradient(160deg,hsl(${h} 38% 30%),hsl(${h} 45% 16%))">
    <span class="badge">1 OF 1</span>
    <span class="fitbadge" style="color:${fitColor(fitScore(listing).score)}">fit ${fitScore(listing).score}</span>
    <svg viewBox="0 0 96 120"><path d="M34 14 L14 30 L26 46 L30 42 L30 106 L66 106 L66 42 L70 46 L82 30 L62 14 Q48 26 34 14Z"
      fill="hsl(${h} 42% 52%)" stroke="hsl(${h} 60% 78%)" stroke-width="2"/>${stripes}</svg></div>`;
}

// ---------- catalogue ----------
function visible() {
  const cat = $('fCat').value, maxP = +$('fPrice').value, minC = +$('fCond').value;
  let items = LISTINGS.filter(l => (!cat || l.category === cat) && l.priceUSD <= maxP && l.conditionScore >= minC);
  const by = $('fSort').value;
  items.sort((a, b) => by === 'price' ? a.priceUSD - b.priceUSD
    : by === 'saving' ? (b.retailUSD - b.priceUSD) - (a.retailUSD - a.priceUSD)
    : fitScore(b).score - fitScore(a).score);
  return items;
}
function render() {
  $('fPriceVal').textContent = '$' + $('fPrice').value;
  $('grid').innerHTML = visible().map(l => `
    <article class="piece">${art(l)}
      <div class="body">
        <h3>${esc(l.title)}</h3><div class="brand">${esc(l.brand)} · size ${esc(l.size)} · ${esc(l.fabric)}</div>
        <div class="price">$${l.priceUSD}<s>$${l.retailUSD} new</s></div>
        <div class="meta">Condition ${l.conditionScore}/10 (${esc(l.condition)}) · ${esc(l.seller)}<br>
        Saves ~${l.co2SavedKg} kg CO₂ vs buying new (est.)</div>
        <div class="actions">
          <button data-open="${l.id}">Try it on</button>
          <button class="ghost" data-short="${l.id}">${shortlist.has(l.id) ? 'Shortlisted ✓' : 'Shortlist'}</button>
        </div>
      </div></article>`).join('') || '<p class="dim">Nothing matches — loosen a filter. New one-offs land daily.</p>';
  document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => openDrawer(b.dataset.open));
  document.querySelectorAll('[data-short]').forEach(b => b.onclick = () => toggleShort(b.dataset.short));
  renderShortlist();
}
function toggleShort(id) {
  shortlist.has(id) ? shortlist.delete(id) : shortlist.add(id);
  try { localStorage.setItem('retry_shortlist', JSON.stringify([...shortlist])); } catch { /* private mode: keep in-memory */ }
  render();
}
function renderShortlist() {
  const items = LISTINGS.filter(l => shortlist.has(l.id));
  $('shortItems').innerHTML = items.length ? items.map(l =>
    `<div class="short-item"><span>${esc(l.title)}<br><span class="dim">fit ${fitScore(l).score} · $${l.priceUSD}</span></span>
     <button class="ghost" data-open="${l.id}">Try on</button></div>`).join('')
    : '<p class="dim">Nothing yet — tap “Shortlist” on a piece.</p>';
  document.querySelectorAll('#shortItems [data-open]').forEach(b => b.onclick = () => openDrawer(b.dataset.open));
  if (items.length) {
    const co2 = items.reduce((s, l) => s + l.co2SavedKg, 0).toFixed(1);
    const saved = items.reduce((s, l) => s + l.retailUSD - l.priceUSD, 0);
    const water = items.reduce((s, l) => s + (l.waterSavedL || 0), 0);
    $('impact').innerHTML = `<p class="dim" style="margin-top:10px">Shortlist total $${items.reduce((s, l) => s + l.priceUSD, 0)}
      — $${saved} under buying new, ~${co2} kg CO₂ and ~${water.toLocaleString()} L water avoided (est.).</p>`;
  } else $('impact').innerHTML = '';
}

// ---------- detail + try-on drawer ----------
let personDataUrl = null, garmentDataUrl = null, currentId = null;
function readPhoto(input, set, imgEl) {
  const file = input.files[0]; if (!file) return;
  if (!['image/jpeg', 'image/png'].includes(file.type)) return setStatus('JPEG or PNG only, please.', true);
  if (file.size > 4 * 1024 * 1024) return setStatus('That photo is over 4 MB — resize to about 1600 px.', true);
  const r = new FileReader();
  r.onload = () => { set(r.result); imgEl.src = r.result; imgEl.hidden = false; };
  r.readAsDataURL(file);
}
function setStatus(msg, err = false) {
  const el = $('tryStatus'); if (!el) return;
  el.textContent = msg; el.className = 'status' + (err ? ' err' : '');
}
function openDrawer(id) {
  const l = LISTINGS.find(x => x.id === id); currentId = id;
  personDataUrl = garmentDataUrl = null;
  const fit = fitScore(l);
  const meas = Object.entries(l.measurementsCm)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)} cm</td></tr>`).join('');
  $('drawerBody').innerHTML = `
    <h2>${esc(l.title)}</h2><div class="brand">${esc(l.brand)} · size ${esc(l.size)} · ${esc(l.fabric)} · sold by ${esc(l.seller)}</div>
    <div class="cols"><div>${art(l)}
      <p class="price" style="margin-top:10px">$${l.priceUSD}<s>$${l.retailUSD} new</s></p>
      <p class="meta">Condition ${l.conditionScore}/10 — ${esc(l.condition)}. One of one: when it sells, it is gone.
      Reserve starts a 15-minute decision timer (demo hold — no payment is taken).</p>
      <div class="actions"><button id="reserveBtn">Reserve 15 min</button>
      <button class="ghost" id="shortBtn">${shortlist.has(l.id) ? 'Shortlisted ✓' : 'Shortlist'}</button></div>
      <p class="status" id="reserveStatus"></p></div>
    <div><h3>Fit for you: <span style="color:${fitColor(fit.score)}">${fit.score}/100</span></h3>
      <ul class="flaws">${fit.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>
      <h3 style="margin-top:10px">Measured flat, doubled</h3><table class="meas">${meas}</table>
      <h3>Honest flaws</h3><ul class="flaws">${l.flaws.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div></div>
    <div class="tryon"><h3>See it on you ${mode === 'mock' ? '(demo mock — no API key on server yet)' : ''}</h3>
      <div class="uploads">
        <div class="drop"><img id="personImg" hidden alt="Your photo">
          <label>Your photo — one adult, full-length, facing camera, JPEG/PNG ≤4 MB
          <input id="personFile" type="file" accept="image/jpeg,image/png"></label></div>
        <div class="drop"><img id="garmentImg" hidden alt="Garment photo">
          <label>${l.garmentImageUrl ? 'Garment photo comes from the listing.' :
            'Garment photo — seed listing has no hosted photo yet, add the seller shot'}
          <input id="garmentFile" type="file" accept="image/jpeg,image/png" ${l.garmentImageUrl ? 'disabled' : ''}></label></div>
      </div>
      <label class="consent"><input id="consent" type="checkbox">
        <span>The person in the photo is an adult who agreed to this try-on, and I have the right to use both images.</span></label>
      <button id="tryBtn">Try it on</button>
      <p class="status" id="tryStatus"></p><div class="result" id="tryResult"></div>
    </div>`;
  $('drawer').hidden = false;
  $('shortBtn').onclick = () => { toggleShort(l.id); $('shortBtn').textContent = shortlist.has(l.id) ? 'Shortlisted \u2713' : 'Shortlist'; };
  $('reserveBtn').onclick = () => {
    if ($('reserveBtn').dataset.holding) return;
    $('reserveBtn').dataset.holding = '1'; $('reserveBtn').disabled = true;
    let left = 15 * 60; const mine = currentId;
    const tick = () => { $('reserveStatus').textContent =
      `Held for you — ${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')} left. Try it on, check the flaws, then decide.`; };
    tick(); const iv = setInterval(() => { if (--left < 0 || $('drawer').hidden || currentId !== mine) clearInterval(iv); else tick(); }, 1000);
  };
  $('personFile').onchange = e => readPhoto(e.target, v => personDataUrl = v, $('personImg'));
  $('garmentFile').onchange = e => readPhoto(e.target, v => garmentDataUrl = v, $('garmentImg'));
  $('tryBtn').onclick = () => runTryOn(l);
}
async function runTryOn(l) {
  if (!personDataUrl) return setStatus('Add your photo first.', true);
  if (!l.garmentImageUrl && !garmentDataUrl) return setStatus('Add the garment photo — this seed listing has no hosted one yet.', true);
  if (!$('consent').checked) return setStatus('Tick the consent box — we only run try-ons on photos people agreed to.', true);
  $('tryBtn').disabled = true; $('tryResult').innerHTML = '';
  setStatus(mode === 'mock' ? 'Mock run — no Clothsy call is made…' : 'Uploading photos and starting your try-on…');
  try {
    const res = await fetch('/api/tryon', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ listingId: l.id, personImage: personDataUrl, garmentImage: garmentDataUrl,
        consent: true, adultConfirmed: true,
        requestId: 'retry-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) }) });
    const job = await res.json();
    if (!res.ok) throw new Error(job.message || 'Try-on could not start.');
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 2500));
      if (currentId !== l.id) return; // drawer moved on: never paint into another piece
      const pollRes = await fetch('/api/tryon/' + encodeURIComponent(job.id));
      const poll = await pollRes.json().catch(() => ({}));
      if (!pollRes.ok) throw new Error(poll.message || 'Try-on status check failed.');
      if (poll.status === 'success') return showResult(l, poll);
      if (poll.status === 'failed') throw new Error(poll.message || 'The try-on failed — no credit was used. Try a clearer photo.');
      setStatus('Stitching you into it… (' + (i + 1) + ')');
    }
    throw new Error('Still working after 100 s — check back in a moment.');
  } catch (e) { setStatus(e.message, true); }
  finally { if (currentId === l.id) { const b = $('tryBtn'); if (b) b.disabled = false; } }
}
function showResult(l, poll) {
  setStatus('Done. Check the drape against the measurements and flaws on the left — the photo sells the look, the numbers sell the fit.');
  const safeUrl = typeof poll.resultUrl === 'string' && /^https:\/\//.test(poll.resultUrl) ? poll.resultUrl : null;
  $('tryResult').innerHTML = poll.mode === 'live' && safeUrl
    ? `<img src="${esc(safeUrl)}" alt="You wearing ${esc(l.title)}" referrerpolicy="no-referrer">
       <p class="dim" style="margin-top:8px">Rendered by the Clothsy AI try-on API. Fit score ${fitScore(l).score}/100 · $${l.priceUSD} · one of one.</p>`
    : `<img src="${personDataUrl}" alt="Your photo">
       <div class="mocknote">DEMO MOCK — this is your own photo, not a Clothsy render. Add CLOTHSY_API_KEY on the
       server and this exact flow returns a real try-on image of you in “${esc(l.title)}”.</div>`;
}

// ---------- boot ----------
for (const c of [...new Set(LISTINGS.map(l => l.category))])
  $('fCat').insertAdjacentHTML('beforeend', `<option>${esc(c)}</option>`);
for (const id of ['pfChest', 'pfWaist', 'pfFit', 'fCat', 'fPrice', 'fCond', 'fSort'])
  $(id).addEventListener('input', render);
$('drawerClose').onclick = () => $('drawer').hidden = true;
$('drawer').addEventListener('click', e => { if (e.target === $('drawer')) $('drawer').hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('drawer').hidden = true; });
fetch('/api/health').then(r => r.json()).then(h => {
  mode = h.mode;
  $('modeBadge').textContent = mode === 'live' ? '● live Clothsy try-ons' : '○ demo mock — server has no API key yet';
  $('modeBadge').classList.toggle('live', mode === 'live');
}).catch(() => { $('modeBadge').textContent = '○ static preview — start the server for try-ons'; });
render();
