#!/usr/bin/env node
/**
 * End-to-end test in real Chrome, against your running Flagsmith and demo site.
 *
 *   docker compose up -d && npm run setup && npm run test:e2e
 *
 * Nothing here is a fixed expected value: what each variation should show is read from
 * Flagsmith, every visitor's behaviour is recorded as it happens, and the test then checks
 * that Flagsmith's own experiment results match that record exactly.
 *
 * It uses its own "E2E" environment (fresh experiment runs each time), so your demo
 * environment is not touched. Options: --visitors N (default 120), --seed S, --headed.
 * Uses your installed Google Chrome; set CHROME_PATH to use another Chromium.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { ROOT, API, BASE, DEMO_URL, call, asList, step, sleep, waitForFlagsmith, ensureLogin, fetchResults } from '../scripts/lib/admin.mjs';
import { provisionDemo, PROMO, MENU, BANNER } from '../scripts/lib/demo.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const VISITORS = Number(arg('--visitors', 120));
const SEED = Number(arg('--seed', Date.now() % 100000));
const CONCURRENCY = 6;
const RUN = Date.now().toString(36);

// Behaviour of simulated visitors (seeded). The test only checks that Flagsmith counts
// exactly what these visitors did; the probabilities just make the variations differ.
const BEHAVIOUR = {
  clickPromo: { control: 0.45, [PROMO.variationKey]: 0.8 },
  addToCart: { control: 0.55, [MENU.variationKey]: 0.85 },
  placeOrder: 0.7,
};

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

async function launchChrome() {
  const headless = !args.includes('--headed');
  if (process.env.CHROME_PATH) return chromium.launch({ executablePath: process.env.CHROME_PATH, headless });
  try {
    return await chromium.launch({ channel: 'chrome', headless });
  } catch (err) {
    try {
      return await chromium.launch({ headless });
    } catch {
      throw new Error(`Could not start Chrome (${err.message.split('\n')[0]}). Install Google Chrome or set CHROME_PATH.`);
    }
  }
}

async function warehouseTotal(envKey) {
  const [connection] = asList(await call('GET', `/environments/${envKey}/warehouse-connections/`));
  return connection ? connection.total_events_received ?? 0 : 0;
}

/** What the page shows for a variation, read from Flagsmith (the flag's variation value). */
async function variationText(projectId, flagName, key, selector) {
  const [feature] = asList(await call('GET', `/projects/${projectId}/features/?search=${flagName}`)).filter((f) => f.name === flagName);
  const option = asList(await call('GET', `/projects/${projectId}/features/${feature.id}/mv-options/`)).find((o) => o.key === key);
  const change = JSON.parse(option.string_value).changes.find((c) => c.selector === selector);
  return change.text;
}

async function main() {
  console.log(`Flagsmith Web Experiments: end-to-end test (run ${RUN}, seed ${SEED}, ${VISITORS} visitors)\n`);
  await waitForFlagsmith();
  await ensureLogin();
  const demoUp = await fetch(`${DEMO_URL}/`).then((r) => r.ok, () => false);
  if (!demoUp) throw new Error(`The demo site is not reachable at ${DEMO_URL}. Run "docker compose up -d".`);

  step('Preparing a fresh run in the "E2E" environment');
  const demo = await provisionDemo('E2E', { fresh: true });
  const { envKey, project, environment } = demo;
  const envConfig = `window.fsweConfig = ${JSON.stringify({ api: `${API}/`, environmentKey: envKey })};`;
  const minified = await readFile(path.join(ROOT, 'dist', 'fs-web-experiments.min.js'), 'utf8').catch(() => null);

  // Expected page content comes from Flagsmith (variation) and from the page itself (control).
  const variantTitle = await variationText(project.id, PROMO.flag, PROMO.variationKey, '#hero-title');
  const controlHtml = await (await fetch(`${DEMO_URL}/`)).text();
  const controlTitle = controlHtml.match(/id="hero-title">([^<]+)</)[1].replace(/&amp;/g, '&');

  const browser = await launchChrome();
  async function visitor({ minifiedScript = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(() => {
      try {
        sessionStorage.setItem('acme_hide_bar', '1'); // the demo-only status bar would cover buttons
      } catch (e) {}
      document.addEventListener('DOMContentLoaded', () => {
        const el = document.getElementById('hero-title');
        window.__titleAtDomReady = el ? el.textContent : null;
      });
    });
    await context.route('**/env.js', (route) => route.fulfill({ contentType: 'application/javascript', body: envConfig }));
    if (minifiedScript) {
      await context.route('**/fswe/fs-web-experiments.js', (route) =>
        route.fulfill({ contentType: 'application/javascript', body: minified })
      );
    }
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    return { context, page, errors };
  }
  const ready = (page) =>
    page.evaluate(async () => {
      const v = await window.fswe.ready;
      return { variants: v, timing: window.fswe.timing, identity: window.fswe.identity, path: location.pathname };
    });
  const drained = (page) =>
    page
      .waitForFunction(() => JSON.parse(localStorage.getItem('fswe_outbox') || '[]').length === 0, null, { timeout: 20000 })
      .then(() => true, () => false);

  try {
    // ---------------------------------------------------------------------------------------
    console.log('\n1. Real visitors through the whole funnel');
    const totalBefore = await warehouseTotal(envKey);
    const truth = {
      promo: { control: { exposed: 0, add: 0, order: 0 }, [PROMO.variationKey]: { exposed: 0, add: 0, order: 0 } },
      menu: { control: { exposed: 0, add: 0, order: 0 }, [MENU.variationKey]: { exposed: 0, add: 0, order: 0 } },
    };
    let expectedEvents = 0;
    const problems = [];
    let next = 0;
    let done = 0;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (next < VISITORS) {
          const index = next++;
          const rng = mulberry32(SEED * 1000 + index);
          const { context, page, errors } = await visitor();
          try {
            await page.goto(`${DEMO_URL}/`);
            const home = await ready(page);
            const pv = home.variants[PROMO.flag] && home.variants[PROMO.flag].variant;
            const mv = home.variants[MENU.flag] && home.variants[MENU.flag].variant;
            if (!pv || !mv) throw new Error(`no variants for ${home.identity}`);
            const title = await page.textContent('#hero-title');
            const expected = pv === PROMO.variationKey ? variantTitle : controlTitle;
            if (title.trim() !== expected.trim()) problems.push(`${home.identity}: ${pv} showed "${title}"`);
            truth.promo[pv].exposed++;
            expectedEvents++;

            if (rng() < BEHAVIOUR.clickPromo[pv]) {
              const menuPath = mv === MENU.variationKey ? '/restaurant-b.html' : '/restaurant.html';
              await page.click('#hero-cta');
              await page.waitForURL((u) => u.pathname === menuPath, { timeout: 15000 });
              await page.waitForLoadState('domcontentloaded');
              await ready(page);
              truth.menu[mv].exposed++;
              expectedEvents++;
              if (rng() < BEHAVIOUR.addToCart[mv]) {
                await page.locator('[data-cta="add"]').first().click();
                truth.promo[pv].add++;
                truth.menu[mv].add++;
                expectedEvents++;
                if (rng() < BEHAVIOUR.placeOrder) {
                  await page.click('#cart-bar');
                  await page.waitForURL((u) => u.pathname === '/checkout.html', { timeout: 15000 });
                  await page.click('form button[type="submit"]');
                  await page.waitForURL((u) => u.pathname === '/thanks.html', { timeout: 15000 });
                  await ready(page);
                  truth.promo[pv].order++;
                  truth.menu[mv].order++;
                  expectedEvents++;
                }
              }
            }
            await page.evaluate(() => window.fswe.flush());
            if (!(await drained(page))) problems.push(`${home.identity}: events still queued after 20 s`);
            if (errors.length) problems.push(`${home.identity}: page error ${errors[0]}`);
          } catch (err) {
            problems.push(`visitor ${index}: ${err.message.split('\n')[0]}`);
          } finally {
            await context.close();
          }
          if (++done % 20 === 0) console.log(`  … ${done}/${VISITORS} visitors`);
        }
      })
    );
    check('Every visitor saw the variation Flagsmith assigned, and the funnel ran without errors', problems.length === 0, problems.slice(0, 3).join('; '));

    // Flagsmith's numbers vs what the browsers actually did.
    await sleep(3000);
    let totalAfter = await warehouseTotal(envKey);
    for (let i = 0; i < 10 && totalAfter - totalBefore < expectedEvents; i++) {
      await sleep(1000);
      totalAfter = await warehouseTotal(envKey);
    }
    check(
      'Flagsmith stored exactly the events the browsers sent (no duplicates, none lost)',
      totalAfter - totalBefore === expectedEvents,
      `expected ${expectedEvents}, Flagsmith received ${totalAfter - totalBefore}`
    );

    const comparisons = [];
    for (const [label, def, experiment] of [
      ['promo', PROMO, demo.promoExperiment],
      ['menu', MENU, demo.menuExperiment],
    ]) {
      const { latest, metrics } = await fetchResults(envKey, experiment.id);
      const payload = (latest && latest.payload) || { metrics: [] };
      const byName = {};
      for (const m of payload.metrics) {
        const meta = metrics.find((a) => a.metric === m.metric_id);
        if (meta) byName[meta.metric_name] = m;
      }
      for (const variant of ['control', def.variationKey]) {
        const t = truth[label][variant];
        const add = (byName['Added to cart'] || { variants: {} }).variants[variant] || { n: 0, sum: 0 };
        const order = (byName['Order placed'] || { variants: {} }).variants[variant] || { n: 0, sum: 0 };
        comparisons.push({ experiment: def.flag, variant, truth: t, flagsmith: { exposed: add.n, add: add.sum, order: order.sum } });
        check(
          `${def.flag} / ${variant}: Flagsmith's exposures and conversions match the browsers`,
          add.n === t.exposed && add.sum === t.add && order.sum === t.order,
          `browsers ${t.exposed} exposed, ${t.add} added, ${t.order} ordered; Flagsmith ${add.n}, ${add.sum}, ${order.sum}`
        );
      }
      const inference = payload.metrics.map((m) => m.inference && m.inference[def.variationKey]).filter(Boolean);
      comparisons.push({ experiment: def.flag, inference, srm: payload.srm_p_value ?? null });
    }

    // ---------------------------------------------------------------------------------------
    console.log('\n2. Speed: first visit vs returning visit');
    const perf = { first: [], returning: [], firstReady: [], returningReady: [], noFlicker: 0, variantVisitors: 0 };
    for (let i = 0; i < 8; i++) {
      const { context, page } = await visitor();
      await page.goto(`${DEMO_URL}/`);
      const first = await ready(page);
      await page.reload();
      const again = await ready(page);
      perf.first.push(first.timing.hiddenMs);
      perf.firstReady.push(first.timing.readyMs);
      perf.returning.push(again.timing.hiddenMs);
      perf.returningReady.push(again.timing.readyMs);
      if (again.variants[PROMO.flag].variant === PROMO.variationKey) {
        perf.variantVisitors++;
        const atDomReady = await page.evaluate(() => window.__titleAtDomReady);
        if (atDomReady && atDomReady.trim() === variantTitle.trim()) perf.noFlicker++;
      }
      if (!again.timing.fromCache) perf.cacheMiss = (perf.cacheMiss || 0) + 1;
      await drained(page);
      await context.close();
    }
    check(
      'Returning visitors are served from the cache and the page is never hidden',
      !perf.cacheMiss && perf.returning.every((ms) => ms === 0),
      `page hidden on first visit: median ${median(perf.first)} ms; returning: median ${median(perf.returning)} ms`
    );
    check(
      'Returning visitors in the variation see it before the page is even ready (no flicker)',
      perf.noFlicker === perf.variantVisitors,
      `${perf.noFlicker}/${perf.variantVisitors} had the variation's headline at DOMContentLoaded`
    );

    // ---------------------------------------------------------------------------------------
    console.log('\n3. Content comes live from Flagsmith (change it there, the site changes)');
    const bannerState = asList(await call('GET', `/features/featurestates/?environment=${environment.id}&feature=${demo.banner.feature.id}`)).find(
      (s) => s.feature_segment === demo.banner.featureSegment.id
    );
    const liveText = `Live from Flagsmith ${RUN}`;
    // Flagsmith's update endpoint needs feature, environment and segment even on a PATCH.
    const setBanner = (enabled, text) =>
      call('PATCH', `/features/featurestates/${bannerState.id}/`, {
        feature: demo.banner.feature.id,
        environment: environment.id,
        feature_segment: demo.banner.featureSegment.id,
        enabled,
        feature_state_value: { type: 'unicode', string_value: JSON.stringify(BANNER.value(text)) },
      });
    const bannerText = async () => {
      const { context, page } = await visitor();
      await page.goto(`${DEMO_URL}/?utm_campaign=${BANNER.campaign}`);
      await ready(page);
      const text = await page.locator('.campaign-banner').first().textContent({ timeout: 1000 }).catch(() => null);
      await context.close();
      return text;
    };
    await setBanner(true, liveText);
    const shown = await bannerText();
    check('A new value set through the Flagsmith API shows up on the site', shown === liveText, `banner: ${JSON.stringify(shown)}`);
    await setBanner(false, liveText);
    const hidden = await bannerText();
    check('Turning the flag off in Flagsmith removes it from the site', hidden === null, `banner: ${JSON.stringify(hidden)}`);
    await setBanner(true, BANNER.text);

    // ---------------------------------------------------------------------------------------
    console.log('\n4. Visual editor → Flagsmith → site');
    const editorText = `Edited in the visual editor ${RUN}`;
    let editorFeature = null;
    {
      const { context, page } = await visitor();
      await page.goto(`${DEMO_URL}/?fs_edit=1`);
      await page.locator('#pick').click();
      await page.locator('#hero-subtitle').click();
      await page.locator('#text').fill(editorText);
      await page.locator('#add').click();
      const json = await page.locator('#json').inputValue();
      await context.close();
      const value = JSON.parse(json);
      check('The editor produced a change for the clicked element', value.changes.some((c) => c.selector === '#hero-subtitle' && c.text === editorText), `selector ${value.changes[0] && value.changes[0].selector}`);
      editorFeature = await call('POST', `/projects/${project.id}/features/`, {
        name: `web_e2e_editor_${RUN}`,
        description: 'Temporary flag created by test/e2e.mjs',
        type: 'STANDARD',
        default_enabled: false,
        initial_value: json,
      });
      const [state] = asList(await call('GET', `/environments/${envKey}/featurestates/?feature=${editorFeature.id}`));
      await call('PATCH', `/environments/${envKey}/featurestates/${state.id}/`, { enabled: true });
    }
    try {
      const { context, page } = await visitor();
      await page.goto(`${DEMO_URL}/`);
      await ready(page);
      const subtitle = await page.textContent('#hero-subtitle');
      await context.close();
      check("The editor's JSON, saved as a flag, changes the live page", subtitle.trim() === editorText, `subtitle: ${JSON.stringify(subtitle.trim())}`);
    } finally {
      await call('DELETE', `/projects/${project.id}/features/${editorFeature.id}/`).catch(() => {});
    }

    // ---------------------------------------------------------------------------------------
    console.log('\n5. The minified build (dist/) works the same');
    if (!minified) {
      check('dist/fs-web-experiments.min.js exists (run npm run build)', false);
    } else {
      const { context, page, errors } = await visitor({ minifiedScript: true });
      await page.goto(`${DEMO_URL}/`);
      const r = await ready(page);
      const title = await page.textContent('#hero-title');
      const pv = r.variants[PROMO.flag] && r.variants[PROMO.flag].variant;
      const expected = pv === PROMO.variationKey ? variantTitle : controlTitle;
      await drained(page);
      await context.close();
      check('Minified script assigns, applies and reports like the source', pv && title.trim() === expected.trim() && !errors.length, `variant ${pv}`);
    }

    await writeReport({ truth, comparisons, perf, expectedEvents, received: totalAfter - totalBefore, project, envKey, demo });
  } finally {
    await browser.close();
  }

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed. Report: test/E2E-REPORT.md`);
  console.log(`Flagsmith: ${BASE}/project/${project.id}/environment/${envKey}/experiments`);
  process.exit(failed.length ? 1 : 0);
}

async function writeReport({ truth, comparisons, perf, expectedEvents, received, demo }) {
  const pct = (x) => `${(100 * x).toFixed(1)}%`;
  const signed = (x) => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}%`;
  let md = `# End-to-end test report\n\nGenerated by \`npm run test:e2e\` on ${new Date().toISOString()} (run ${RUN}, seed ${SEED}).\n`;
  md += `Real Chrome, ${VISITORS} visitors, against self-hosted Flagsmith and the demo site. `;
  md += 'Nothing is a stored expected value: the browsers\' actual behaviour is recorded, then compared with what Flagsmith computed.\n\n';
  md += `## Checks\n\n${checks.map((c) => `- ${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`).join('\n')}\n\n`;
  md += '## What the browsers did vs what Flagsmith computed\n\n| Experiment | Variant | Exposed (browsers / Flagsmith) | Added to cart | Order placed |\n|---|---|---|---|---|\n';
  for (const c of comparisons.filter((x) => x.truth)) {
    md += `| ${c.experiment} | ${c.variant} | ${c.truth.exposed} / ${c.flagsmith.exposed} | ${c.truth.add} / ${c.flagsmith.add} | ${c.truth.order} / ${c.flagsmith.order} |\n`;
  }
  md += `\nEvents sent by the browsers: ${expectedEvents}; events Flagsmith received: ${received}.\n`;
  for (const c of comparisons.filter((x) => x.inference)) {
    if (!c.inference.length) {
      md += `\n${c.experiment}: Flagsmith is still collecting data (it needs 50 people per variant before it estimates lift).\n`;
    } else {
      md += `\n${c.experiment}, Flagsmith's estimate for the variation: ${c.inference
        .map((i) => `lift ${signed(i.lift)} [${signed(i.ci_low)}, ${signed(i.ci_high)}], chance to beat control ${pct(i.chance_to_win)}`)
        .join('; ')}.\n`;
    }
  }
  md += `\n## Speed\n\n| | Page hidden (median) | Variations applied, ready (median, ms after navigation start) |\n|---|---|---|\n`;
  md += `| First visit | ${median(perf.first)} ms | ${median(perf.firstReady)} ms |\n| Returning visit (cached flags) | ${median(perf.returning)} ms | ${median(perf.returningReady)} ms |\n`;
  md += `\nReturning visitors in the variation who already had its headline at DOMContentLoaded: ${perf.noFlicker}/${perf.variantVisitors}.\n`;
  md += `\nSee them in Flagsmith: ${BASE} → ${demo.project.name} → E2E environment → Experiments.\n`;
  await writeFile(path.join(ROOT, 'test', 'E2E-REPORT.md'), md);
}

main().catch((err) => {
  console.error(`\nEnd-to-end test failed to run: ${err.stack || err.message}`);
  process.exit(1);
});
