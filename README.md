# Flagsmith Web Experiments

**No-code A/B tests, split-URL tests and personalization for any website, built on self-hosted Flagsmith.**

Paste one `<script>` tag into any site (WordPress, Shopify, Webflow, plain HTML, a React app). Marketers then change
headlines, buttons, images and whole pages from Flagsmith, with a point-and-click visual editor, and Flagsmith's own
Experimentation engine decides the winner. No deploys, no SDK code, and no third-party A/B testing service.

Built for the Flagsmith hackathon, **Track 03: Build on Open Source Flagsmith**.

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
<script src="https://your-site.com/fs-web-experiments.js"
        data-api="https://flagsmith.your-company.com/api/v1/"
        data-environment-key="YOUR_CLIENT_SIDE_ENVIRONMENT_KEY"></script>
```

Host `src/fs-web-experiments.js` and `src/fs-editor.js` side by side (any static host or CDN). Keep the tag in `<head>`
without `async`/`defer`, so it can hide the page for a moment and avoid a flash of the original content.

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

The event names must match your Flagsmith metrics. Events are queued in `localStorage` until Flagsmith accepts them,
so a click that navigates away is not lost.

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

`window.fswe` exposes `ready` (a Promise of the visitor's variants), `variants`, `identity`, `track()`, `flush()` and `reset()`.

---

## How it works

```
Visitor's browser                                      Your self-hosted Flagsmith
───────────────────────────────────────────────        ─────────────────────────────────────
fs-web-experiments.js (≈10 KB gzipped, no deps)
  hide page ─┐
             ├─ POST /api/v1/identities/  ──────────►  bucket identity into a variation
             │      (anonymous ID + traits)  ◄──────── flags + variant key + experiment
  apply variation's changes / redirect
  show page
  $flag_exposure, goal events ─ POST /api/v1/events ─►  stored in Postgres / your warehouse
                                                       Experimentation: Bayesian results,
                                                       guardrails, SRM check, winner rollout
```

The script uses the same endpoints and event format as Flagsmith's own SDKs, so results show up on the
*Experiments* page like any other experiment.

---

## Checked against two real Flagsmith experiments

To check that results from this script match results from hand-written SDK code, I rebuilt two Track 01 experiments,
[RepairWise](compare/apps/repairwise.mjs) and [Slotwise](compare/apps/slotwise.mjs). Their simulated audiences were
ported unchanged, run through this script's event pipeline (`readFlags`, `buildExposure`, `buildEvent`), and Flagsmith
computed the results. Run `npm run compare` to reproduce it.

| Experiment, primary metric | Official SDK (recorded) | fs-web-experiments | Same conclusion |
|---|---|---|---|
| RepairWise: repair chosen | +18.3% [+2.1%, +34.5%] | +32.6% [+14.1%, +51.0%] | ✅ variation higher |
| Slotwise: off-peak slot chosen | +83.0% [+44.9%, +121.2%] | +59.8% [+29.4%, +90.2%] | ✅ variation higher |

All 6 metrics (primary, secondary, guardrails) reached the same conclusion. Full tables are in
[compare/RESULTS.md](compare/RESULTS.md). The runs assign visitors independently, so the exact numbers differ by
sampling noise.

The comparison also shows where the line is. RepairWise's change (show a comparison table) only affects what the page
shows, so it moves to no-code completely. Slotwise's change sets the price the checkout charges, so that kind of test
still needs the app to read the variant.

---

## Good to know

- **Trust:** anyone who can edit `web_*` flags can change your pages (including HTML), so only give flag edit rights in that environment to people you'd let edit the site.
- **Privacy:** the script stores an anonymous ID in `localStorage` and a cookie. If you need consent first, load the script after consent.
- **Flicker:** the page is hidden until variations are applied, at most `data-timeout` ms (1.5 s by default).
- **Events:** delivered at least once from a normal page; events sent while a page is closing are sent once, without retry.
- **Experimentation is in beta in Flagsmith.** Tested here against self-hosted Flagsmith (image of 23 Nov 2026). Flagsmith Cloud should work with `data-events-url`, but that path is untested.
- **Free plan limit:** Flagsmith allows one project per organisation on the free subscription, so the comparison runs in its own organisation.

## Project structure

```
src/fs-web-experiments.js   the script: flags → page changes, exposures, goals, traits
src/fs-editor.js            the visual editor (loaded only with ?fs_edit=1)
demo/                       Acme Eats demo site (served by Caddy at :8080)
docker-compose.yml          Flagsmith + Postgres + task processor + demo server
scripts/setup.mjs           creates the demo org, flags, metrics, experiments and segment
scripts/lib/admin.mjs       tiny Flagsmith Admin API client (no dependencies)
compare/                    parity check against RepairWise and Slotwise
test/core.test.js           unit tests (npm test)
```

## Development

```bash
npm test
```

```bash
npm run compare
```

## License

MIT
