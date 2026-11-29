# Flagsmith Web Experiments

**No-code A/B tests, split-URL tests and personalization for any website, built on self-hosted Flagsmith.**

Paste one `<script>` tag into any site (WordPress, Shopify, Webflow, plain HTML, a React app). Marketers then change
headlines, buttons, images and whole pages from Flagsmith, with a point-and-click visual editor, and Flagsmith's own
Experimentation engine decides the winner. No deploys, no SDK code, and no third-party A/B testing service.

Built for the Flagsmith hackathon, **Track 03: Build on Open Source Flagsmith**.

▶ **[Watch the 39-second demo](video/demo.mp4)**: the problem, the live demo, the visual editor and Flagsmith's dashboard picking the winner.
[![CI](https://github.com/rokadepiyush49-rgb/AcmeNotes-Flagsmith/actions/workflows/ci.yml/badge.svg)](https://github.com/rokadepiyush49-rgb/AcmeNotes-Flagsmith/actions/workflows/ci.yml) (CI starts Flagsmith in Docker and runs the real-Chrome end-to-end test on every push)

---

## Why this exists

Google Optimize, the free and easy A/B tool most small teams used, was shut down in September 2023. The tools that
replaced it (VWO, AB Tasty, Optimizely, Convert…) are paid SaaS products that send your visitors' data to someone
else's servers.

Flagsmith is open source and now has native Experimentation: Bayesian statistics, guardrail metrics, a sample-ratio
check and winner rollout, and it works on the free self-hosted edition. What it doesn't have is what made Optimize
easy for non-developers:

| What the A/B testing tools have | Flagsmith on its own | With this project |
|---|---|---|
| Split traffic A/B/n, consistent per visitor | ✅ multivariate flags | ✅ uses them |
| Statistics that pick a winner | ✅ native Experimentation | ✅ uses it, nothing re-implemented |
| Visual editor: change a page without code | ❌ every variation needs a code change | ✅ click, edit, copy JSON |
| Split-URL (redirect) tests | ❌ | ✅ `"redirect": "/pricing-b"` |
| No-code conversion goals (clicks, page visits) | ❌ SDK `trackEvent` in code | ✅ `web_goals` flag or `data-fs-goal` |
| Exposure when an element appears (modal, quote, lazy content) | ✅ in code | ✅ `"trigger": ".quote"` |
| Personalization by campaign, device, referrer | ✅ segments, if your code sends traits | ✅ traits collected automatically |
| One-command self-hosted setup with a working example | ❌ | ✅ `docker compose up && npm run setup` |

---

## Quick start (about 3 minutes)

You need Docker and Node.js 18+.

```bash
git clone https://github.com/rokadepiyush49-rgb/AcmeNotes-Flagsmith.git && cd AcmeNotes-Flagsmith
```

```bash
docker compose up -d
```

```bash
npm run setup
```

Then open **http://localhost:8080**: a demo food-delivery site, Acme Eats, with three things already running:

1. **A/B test** `web_home_promo`: half of visitors see a "free delivery" promo instead of "food in 15 minutes".
2. **Split-URL test** `web_restaurant_menu`: half of visitors who open `/restaurant.html` get the photo-first menu at `/restaurant-b.html`.
3. **Personalization** `web_weekend_banner`: visitors who arrive with `?utm_campaign=weekend` see a campaign banner (a Flagsmith segment, no code).

Add a dish and place an order; the `add_to_cart` and `order_placed` conversions go to Flagsmith. Use **New visitor** in
the bar at the bottom to be bucketed again, and **Edit** to open the visual editor.

Flagsmith runs at **http://localhost:8000** (the login that `npm run setup` created is in `.env`). Open
*Experiments* to see exposures, conversions, lift, credible intervals and the verdict.

> Port 8000 or 8080 already in use? Copy `.env.example` to `.env` and set `FLAGSMITH_PORT` / `DEMO_PORT` first.

---

## Use it on your own site

### 1. Run Flagsmith with Experimentation on

Use this repo's `docker-compose.yml`, or add `EXPERIMENTATION_ENABLED: 'true'` to your own Flagsmith API settings.
In the dashboard, open *Environment settings → Warehouse* and enable **Flagsmith database** (fine for trying it out)
or connect ClickHouse/PostgreSQL for production. Kubernetes users can use Flagsmith's Helm chart: the script doesn't
care how Flagsmith is hosted.

### 2. Add one tag to your site's `<head>`

```html
<script src="https://cdn.jsdelivr.net/gh/rokadepiyush49-rgb/AcmeNotes-Flagsmith@main/dist/fs-web-experiments.min.js"
        data-api="https://flagsmith.your-company.com/api/v1/"
        data-environment-key="YOUR_CLIENT_SIDE_ENVIRONMENT_KEY"></script>
```

That loads the minified build (6.7 KB gzipped) straight from this repo through jsDelivr; the visual editor is
loaded from the same place only when someone opens `?fs_edit=1`. For production, pin a release tag instead of
`@main`, or host `dist/fs-web-experiments.min.js` and `dist/fs-editor.min.js` side by side yourself. Keep the tag in
`<head>` without `async`/`defer`, so it can hide the page for a moment on a first visit and avoid a flash of the
original content.

| Attribute | Default | What it does |
|---|---|---|
| `data-api` | Flagsmith Edge | Your Flagsmith API URL, ending in `/api/v1/` |
| `data-environment-key` | required | Client-side environment key |
| `data-events-url` | `<api>events` | Only for an ingestion service or Flagsmith Cloud |
| `data-prefix` | `web_` | Which flags the script handles |
| `data-goals-flag` | `web_goals` | Flag that holds no-code conversion goals |
| `data-timeout` | `1500` | Longest time (ms) the page stays hidden while flags load |
| `data-identity` | anonymous ID | Your own user ID, if you have one |
| `data-anti-flicker="false"` | on | Don't hide the page while loading |
| `data-collect-traits="false"` | on | Don't send UTM, device, language or referrer traits |
| `data-cache="false"` | on | Don't apply cached flags for returning visitors |
| `data-cache-max-age` | `604800` | Seconds a cached answer may be used (it's refreshed on every page view anyway) |

The same options can be set in JavaScript before the tag, as `window.fsweConfig = { environmentKey: '…', … }`.
TypeScript types for `window.fswe` and `window.fsweConfig` are in [`types/`](types/fs-web-experiments.d.ts).

### 3. Create an experiment in Flagsmith

1. Create a **multivariate flag** whose name starts with `web_`, for example `web_checkout_button`.
2. Open your site with `?fs_edit=1`, click **Select an element**, make your change, and press **Copy JSON**.
3. Paste that JSON as the flag variation's value. Give the control the same `pages` and no changes, e.g. `{"pages": ["/checkout"], "changes": []}`.
4. Create metrics for your goal events and start an experiment on the flag (*Experiments → Create*).

### Variation JSON

```json
{
  "pages": ["/", "/pricing", "/blog/*"],
  "trigger": ".quote",
  "redirect": "/pricing-b",
  "css": ".cta { border-radius: 999px }",
  "changes": [
    { "selector": "#hero-title", "text": "Free delivery on your first 3 orders" },
    { "selector": "#hero-cta", "style": { "background": "#1a9f53" }, "attr": { "href": "/signup?plan=free" } },
    { "selector": ".promo p", "html": "No minimum order. <b>15 minutes</b>." },
    { "selector": "#testimonials", "hide": true },
    { "selector": ".card", "addClass": "featured", "removeClass": "muted" },
    { "selector": "main", "position": "afterbegin", "insertHtml": "<div class='banner'>Weekend sale</div>" }
  ]
}
```

| Key | Meaning |
|---|---|
| `pages` | Where the variation applies: paths, `*` wildcards or full URLs. `/x` matches `/x/`, and `/` matches `/index.html`. Empty = every page. |
| `changes` | Edits, re-applied automatically when a single-page app re-renders. |
| `css` | A stylesheet added to the page. |
| `redirect` | Split-URL test: send this variation's visitors to another URL (query string and hash kept, no loops). |
| `trigger` | Record the exposure only once this element is on the page, not on page load. Use the same trigger in every variation. |

### Goals (conversions) without code

- A **page or click goal** in the `web_goals` flag (a plain flag whose value is JSON):

  ```json
  [{ "event": "add_to_cart", "click": "[data-cta='add']" }, { "event": "order_placed", "page": "/thanks" }]
  ```

- Or an **attribute** on any element: `<button data-fs-goal="signup" data-fs-goal-value="49">`.
- Or from code: `fswe.track('purchase', { value: 49.5 })`.

The event names must match your Flagsmith metrics. Events are sent as they happen and stay in `localStorage` until
Flagsmith confirms them. A click that opens another page of your site is sent by that page as it loads, so it's
never cut off mid-request.

### Personalization with segments

The script sends traits Flagsmith segments can match on: `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`,
`utm_term`, `device` (mobile/desktop), `language` and `referrer` (host), plus your own via
`window.fsweConfig = { traits: { plan: 'pro' } }`. Make a `web_*` flag that is off by default, add a segment override
that turns it on with a variation JSON, and only that segment sees the change.

### QA and debugging

| URL parameter | What it does |
|---|---|
| `?fs_edit=1` / `?fs_edit=0` | Open / close the visual editor (experiments pause in that tab) |
| `?fs_identity=qa_1` | Act as a specific identity for this tab, to check each variation; `?fs_identity=` clears it |
| `?fs_debug=1` | Log what the script does to the console |

`window.fswe` exposes `ready` (a Promise of the visitor's variants), `variants`, `identity`, `timing`, `track()`,
`flush()` and `reset()`. In a React or Vue component you can read `fswe.variants` and branch in code, while marketers
keep using the visual editor for everything else.

---

## How it works

```
Visitor's browser                                      Your self-hosted Flagsmith
───────────────────────────────────────────────        ─────────────────────────────────────
fs-web-experiments.min.js (6.7 KB gzipped, no deps)
  returning visitor? apply cached flags at once
  first visit? hide page (≤ 1.5 s) ─┐
             ├─ POST /api/v1/identities/  ──────────►  bucket identity into a variation
             │      (anonymous ID + traits)  ◄──────── flags + variant key + experiment
  apply variation's changes / redirect, cache flags
  show page
  $flag_exposure, goal events ─ POST /api/v1/events ─►  stored in Postgres / your warehouse
                                                       Experimentation: Bayesian results,
                                                       guardrails, SRM check, winner rollout
```

The script uses the same endpoints and event format as Flagsmith's own SDKs, so results show up on the
*Experiments* page like any other experiment. Only Flagsmith's fresh answer records exposures; the cache only
decides what the page shows first. If the fresh answer disagrees with the cache (say, an experiment ended), the
script reloads the page once so a visitor never sees two variations mixed.

---

## Tested end to end, in a real browser

`npm run test:e2e` drives real Chrome through the demo site against your running Flagsmith. Visitors land, get
bucketed, click, add to cart and order, and the test records what each browser actually did. It then asks Flagsmith for
its experiment results and checks they match **exactly**. Nothing in the test is a stored expected value: what each
variation should show is read from Flagsmith. Latest run, on a freshly reset Flagsmith, with 120 visitors
([full report](test/E2E-REPORT.md)):

| Check | Result |
|---|---|
| Events the browsers sent vs events Flagsmith stored | 270 / 270, none lost, none duplicated |
| Exposures and conversions per variant, browsers vs Flagsmith (4 variants × 3 numbers) | all identical |
| Change a flag value through the API → the live site changes; turn it off → it's gone | ✅ |
| Visual editor → JSON saved as a flag → the live page changes | ✅ |
| Minified build behaves like the source | ✅ |
| 13 checks in total | 13 / 13 pass |

### Speed

| | Page hidden while loading (median) | Variations applied (median, from navigation start) |
|---|---|---|
| First visit | 43 ms | 63 ms |
| Returning visit (flags cached in the browser) | **0 ms** | 38 ms |

Returning visitors get their variation from a local cache straight away, with Flagsmith's fresh answer fetched in the
background, so they never see a hidden page or a flash of the original. (Local Docker numbers: on a real network the
first visit waits one round trip to your Flagsmith, the returning visit still waits for nothing.)

## Same results as the official Flagsmith SDK

`npm run compare` runs two real experiment designs from the Track 01 apps [RepairWise](compare/apps/repairwise.mjs)
and [Slotwise](compare/apps/slotwise.mjs) twice, live, on the same Flagsmith: once with the **official Flagsmith JS
SDK** (hand-written integration) and once through **this script's event code**, with the same simulated people.
Flagsmith computes both results; nothing is stored or copied.

| Experiment, primary metric | Official SDK | fs-web-experiments | Agree? |
|---|---|---|---|
| RepairWise: repair chosen (544 people each) | +23.1% [+6.0%, +40.2%] | +18.4% [+2.3%, +34.5%] | ✅ both "higher", z = −0.39 |
| Slotwise: off-peak slot chosen (820 each) | +73.6% [+35.3%, +111.9%] | +91.7% [+50.0%, +133.4%] | ✅ both "higher", z = 0.63 |

All 6 metrics (primary, secondary, guardrails) agree within sampling noise (|z| < 1.96) and reach the same
conclusion; full tables in [compare/RESULTS.md](compare/RESULTS.md). Each pipeline's people are bucketed
independently, so the numbers differ a little, and on an earlier run two borderline metrics flipped between "higher"
and "no clear difference" while still agreeing within noise. The exact proof is the end-to-end test above.

The comparison also shows where the line is. RepairWise's change (show a comparison table) only affects what the page
shows, so it moves to no-code completely. Slotwise's change sets the price the checkout charges, so that kind of test
still needs the app to read the variant.

---

## Good to know

- **Trust:** anyone who can edit `web_*` flags can change your pages (including HTML), so only give flag edit rights in that environment to people you'd let edit the site.
- **Privacy:** the script stores an anonymous ID in `localStorage` and a cookie. If you need consent first, load the script after consent.
- **Flicker:** on a first visit the page is hidden until variations are applied, at most `data-timeout` ms (1.5 s by default). Returning visitors are never hidden.
- **Events:** sent as they happen and kept until Flagsmith confirms them, so a slow network or a click to another page doesn't lose them. If a request is cut off mid-flight it's retried after 8 s, which can very rarely count an event twice; Flagsmith counts exposures and "occurred" metrics once per visitor anyway, so only Count/Sum/Mean metrics could notice. Events created just as a visitor leaves your site go out on their next visit.
- **Single-page apps:** client-side navigation (`pushState`) is followed and re-evaluated; changes are re-applied when the framework re-renders. For React/Next components it's cleaner to read `fswe.variants` in code than to edit server-rendered markup.
- **Content Security Policy:** variations add inline styles and HTML; a strict CSP that blocks inline styles will block `style`/`css` changes.
- **Experimentation is in beta in Flagsmith.** Tested here against self-hosted Flagsmith (image of 23 Nov 2026) in Chrome. Flagsmith Cloud should work with `data-events-url`, and Firefox/Safari should work, but those are untested.
- **Free plan limit:** Flagsmith allows one project per organisation on the free subscription, so the comparison runs in its own organisation.

## Project structure

```
src/fs-web-experiments.js   the script: flags → page changes, exposures, goals, traits, cache
src/fs-editor.js            the visual editor (loaded only with ?fs_edit=1)
dist/                       minified builds (npm run build), what the CDN tag loads
types/                      TypeScript types for window.fswe and window.fsweConfig
demo/                       Acme Eats demo site (served by Caddy at :8080)
docker-compose.yml          Flagsmith + Postgres + task processor + demo server
scripts/setup.mjs           creates the demo org, flags, metrics, experiments and segment
scripts/lib/                Flagsmith Admin API client and the demo's experiment definitions
test/core.test.js           unit tests (npm test)
test/e2e.mjs                end-to-end test in Chrome (npm run test:e2e), writes test/E2E-REPORT.md
compare/                    live official-SDK vs fs-web-experiments comparison (npm run compare)
.github/workflows/ci.yml    CI: unit tests, build check, Flagsmith in Docker, end-to-end test
```

## Development

`npm run setup` needs nothing installed. For the rest, run `npm install` once: it adds dev-only tools
(`playwright-core`, which drives your installed Chrome, `esbuild`, and the official `@flagsmith/flagsmith` SDK for the
comparison). The script itself has no dependencies.

| Command | What it does |
|---|---|
| `npm test` | Unit tests for the script's logic (Node, no browser) |
| `npm run build` | Minify `src/` into `dist/` |
| `npm run test:e2e` | Real Chrome against your running Flagsmith and demo site; checks Flagsmith's numbers against what the browsers did |
| `npm run compare` | Runs the official Flagsmith SDK and this script side by side on two real experiment designs |

The end-to-end test and the comparison use their own Flagsmith environments, so they never touch the demo's.

## License

MIT
