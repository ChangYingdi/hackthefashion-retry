# ReTry — secondhand, tried on first

Every secondhand piece is one of one: no size run, no returns, and a size
label that may be lying. ReTry is a resale storefront built for that
reality — **try the one-off on before it's gone.**

Built for **HackTheFashion Global'26** (track: Fashion for Everyone —
resale & sustainability; also fits Try-On Commerce).

## What it does

- **Measurement fit score, not size labels.** Sellers list flat
  measurements; shoppers keep a body profile (chest/waist + preferred
  ease). Every piece is scored against your body with plain-language
  notes ("waist: snug, 2 cm ease", "chest: will not close").
- **Virtual try-on on the piece you're actually buying.** One photo of
  you + the garment photo go to the **Clothsy AI try-on API**; the result
  comes back next to the measurements and the honest flaw list, so the
  photo sells the look and the numbers sell the fit.
- **Honest flaws, condition score, seller history** on every listing —
  the stuff that decides a no-returns purchase.
- **Reserve for 15 minutes.** One-of-one means deciding fast; a hold
  timer gives you time to try on and check flaws without losing the piece.
- **Shortlist with impact totals** — price vs buying new, estimated
  CO₂ avoided (labelled as estimates, not audited figures).

## How the Clothsy integration works

The API key never reaches the browser. Our zero-dependency Node server
proxies everything (`server/clothsy.mjs`):

1. `POST /api/tryon` — consent + adult confirmation enforced server-side,
   JPEG/PNG magic-byte and 4 MB checks, per-IP rate limit (protects the
   team's 100-credit pool), client `requestId` reused as the Clothsy
   `Idempotency-Key` so retries never double-charge.
2. Server uploads your photo (and the garment photo, when the listing has
   no hosted one) via Clothsy `POST /images`, then starts the try-on with
   `POST /tryons` (`consent: true`, garment title for better placement).
3. `GET /api/tryon/:id` polls Clothsy `GET /tryons/{id}` until
   `success`/`failed`; failed try-ons cost no credit.
4. `GET /api/credits` proxies the account balance; `GET /api/health`
   reports live/mock mode.

**No key yet?** The server runs in clearly-labelled **mock mode**: the
full flow works end to end, but the result panel says DEMO MOCK and shows
your own photo — it never fabricates a render. Drop the key in and the
same flow returns real try-ons.

## Run it

```bash
cp .env.example .env   # then put your CLOTHSY_API_KEY in .env (gitignored)
npm start              # http://localhost:4173
npm test               # smoke test, mock mode, no key needed
```

Node 18+, no dependencies to install. Seed listings (`public/data.js`)
have no hosted garment photos, so live try-on asks for the seller's
garment shot at try-on time; a real listing would set `garmentImageUrl`
to its HTTPS product photo and skip that step.

## 中文说明

ReTry 是为 HackTheFashion Global'26 做的二手衣物先试穿店面：每件都是孤品、
无退换、尺码标不可信，所以先用实测尺寸给身体打匹配分，再用 Clothsy AI
试穿 API 把衣服穿到买家自己身上看效果，旁边摆着瑕疵清单和条件分，
15 分钟预留锁定孤品。API key 只存服务端环境变量，浏览器永远看不到；
没 key 时是明确标注的 mock 模式，不伪造试穿图。运行：`npm start`，
测试：`npm test`（零依赖，Node 18+）。
