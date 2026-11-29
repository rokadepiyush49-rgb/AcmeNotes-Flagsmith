#!/usr/bin/env node
/**
 * Live head-to-head on your self-hosted Flagsmith: the official Flagsmith JS SDK
 * (hand-coded, like the RepairWise and Slotwise Track 01 apps) vs fs-web-experiments.
 * Nothing is stored or copied: both pipelines run now and Flagsmith computes both results.
 *
 * For each app, in one Flagsmith environment:
 *   - SDK pipeline:  flag sdk_*  -> getExperimentFlag() records the exposure, trackEvent() the choice
 *   - fs-web-experiments: flag web_* -> identify, readFlags(), buildExposure(), buildEvent() from
 *     src/fs-web-experiments.js, posted to /api/v1/events as the browser script posts them
 * Both get the same simulated people (the app's own behaviour model, ported in compare/apps).
 *
 *   npm run compare                       # both apps
 *   node compare/run.mjs repairwise       # one app; --visitors N --seed S to change the run
 */
import { createRequire } from 'node:module';
import { writeFile, mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createFlagsmithInstance } from '@flagsmith/flagsmith/isomorphic';
import {
  ROOT,
  BASE,
  API,
  call,
  step,
  sleep,
  waitForFlagsmith,
  ensureLogin,
  ensureEnvironment,
  ensureFlagsmithDatabaseWarehouse,
  ensureMultivariateFlag,
  ensureMetric,
  ensureExperiment,
  fetchResults,
} from '../scripts/lib/admin.mjs';
import repairwise from './apps/repairwise.mjs';
import slotwise from './apps/slotwise.mjs';

const require = createRequire(import.meta.url);
const fswe = require('../src/fs-web-experiments.js');

const APPS = { repairwise, slotwise };
const args = process.argv.slice(2);
const flagValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const selected = args.find((a) => APPS[a]) ? [APPS[args.find((a) => APPS[a])]] : Object.values(APPS);
const RESULTS_DIR = path.join(ROOT, 'compare', 'results');

const pct = (x) => (x == null ? 'n/a' : `${(100 * x).toFixed(1)}%`);
const signed = (x) => (x == null ? 'n/a' : `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}%`);
const verdict = (m) => (m.ci_low == null ? 'collecting data' : m.ci_low > 0 ? 'higher' : m.ci_high < 0 ? 'lower' : 'no clear difference');

async function pool(count, concurrency, worker) {
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < count) await worker(next++);
    })
  );
}

/** fs-web-experiments' code path, exactly as the browser script runs it. */
async function runScriptPipeline(app, envKey, visitors, seed, run) {
  const cfg = { prefix: 'web_', goalsFlag: 'web_goals' };
  const events = [];
  const counts = { notInExperiment: 0 };
  await pool(visitors, 10, async (index) => {
    const identifier = `web_${run}_${index}`;
    const body = await call(
      'POST',
      '/identities/',
      { identifier, traits: [{ trait_key: 'device', trait_value: 'desktop' }] },
      { environmentKey: envKey }
    );
    const flag = fswe.readFlags(body.flags, cfg).find((f) => f.name === app.flag);
    if (!flag || !flag.inExperiment) return counts.notInExperiment++;
    const result = app.visit({ index, seed, person: `p_${run}_${index}`, variant: flag.variant });
    if (!result.exposed) return; // never reached the trigger element, so never exposed
    const ts = Date.now();
    events.push(fswe.buildExposure(flag, identifier, '/', ts));
    result.events.forEach((e, i) => events.push(fswe.buildEvent(e.event, identifier, { value: e.value, page: '/' }, ts + 1 + i)));
  });
  let accepted = 0;
  for (let i = 0; i < events.length; i += 50) {
    accepted += (await call('POST', '/events', { events: events.slice(i, i + 50) }, { environmentKey: envKey })).accepted;
  }
  return { sent: events.length, accepted, ...counts };
}

/** The official Flagsmith JS SDK, used the way the Track 01 apps use it. */
async function runSdkPipeline(app, envKey, visitors, seed, run) {
  const counts = { notInExperiment: 0, exposures: 0, conversions: 0 };
  await pool(visitors, 8, async (index) => {
    const identifier = `sdk_${run}_${index}`;
    const flagsmith = createFlagsmithInstance();
    await flagsmith.init({
      environmentID: envKey,
      api: `${API}/`,
      identity: identifier,
      cacheFlags: false,
      enableEvents: true,
      eventProcessorConfig: { eventsApiUrl: `${BASE}/api/`, flushInterval: 60_000 },
    });
    try {
      const flag = flagsmith.getAllFlags()[app.sdk.flag];
      if (!flag || !flag.experiment || !flag.experiment.inExperiment) return counts.notInExperiment++;
      const variant = flag.variant || 'control';
      const result = app.visit({ index, seed, person: `p_${run}_${index}`, variant });
      if (!result.exposed) return;
      flagsmith.getExperimentFlag(app.sdk.flag); // records $flag_exposure
      counts.exposures++;
      for (const e of result.events) {
        flagsmith.trackEvent(e.event, e.value == null ? undefined : { value: e.value });
        counts.conversions++;
      }
    } finally {
      await flagsmith.close(10_000); // sends the buffered exposure and events
    }
  });
  return counts;
}

function summarise(variantKey, latest, attached) {
  const payload = latest && latest.payload;
  if (!payload) return null;
  const metrics = {};
  for (const m of payload.metrics || []) {
    const meta = attached.find((a) => a.metric === m.metric_id);
    const c = m.variants.control || { n: 0, sum: 0 };
    const v = m.variants[variantKey] || { n: 0, sum: 0 };
    const inf = (m.inference || {})[variantKey];
    metrics[meta ? meta.metric_name : `metric ${m.metric_id}`] = {
      control: [c.sum, c.n],
      variant: [v.sum, v.n],
      lift: inf ? inf.lift : null,
      ci_low: inf ? inf.ci_low : null,
      ci_high: inf ? inf.ci_high : null,
      chance_to_win: inf ? inf.chance_to_win : null,
    };
  }
  const first = Object.values(metrics)[0];
  return {
    as_of: latest.as_of,
    exposures: first ? { control: first.control[1], [variantKey]: first.variant[1] } : {},
    srm_p_value: payload.srm_p_value ?? null,
    metrics,
  };
}

function row(spec, sdk, web) {
  const rate = ([sum, n]) => (n ? sum / n : 0);
  const fmt = spec.aggregation === 'mean' ? (x) => `₹${x.toFixed(2)}` : pct;
  const show = (m) => ({
    control: fmt(rate(m.control)),
    variant: fmt(rate(m.variant)),
    lift: signed(m.lift),
    ci: `${signed(m.ci_low)} to ${signed(m.ci_high)}`,
    chance: pct(m.chance_to_win),
    verdict: verdict(m),
  });
  const inside = (x, m) => x != null && m.ci_low != null && x >= m.ci_low && x <= m.ci_high;
  // Do the two pipelines disagree by more than sampling noise? Two-sided z-test on the
  // difference of the lifts, with each standard error taken from Flagsmith's 95% interval.
  let z = null;
  if (sdk.lift != null && web.lift != null) {
    const se = (m) => (m.ci_high - m.ci_low) / (2 * 1.96);
    z = (web.lift - sdk.lift) / Math.sqrt(se(sdk) ** 2 + se(web) ** 2);
  }
  return {
    metric: spec.name,
    role: spec.role,
    sdk: show(sdk),
    web: show(web),
    same_verdict: verdict(sdk) === verdict(web),
    lifts_consistent: inside(web.lift, sdk) && inside(sdk.lift, web),
    z: z == null ? null : Number(z.toFixed(2)),
    within_noise: z == null ? null : Math.abs(z) < 1.96,
  };
}

async function runApp(app) {
  console.log(`\n=== ${app.title}`);
  // Flagsmith's free subscription allows one project per organisation, so the comparison
  // gets its own organisation and project, with one environment per app.
  const { project, environment } = await ensureEnvironment('Parity checks', 'Track 01 parity', app.environment);
  const envKey = environment.api_key;
  await ensureFlagsmithDatabaseWarehouse(envKey);
  const metrics = [];
  for (const spec of app.metrics) metrics.push({ id: (await ensureMetric(envKey, spec)).id, expected_direction: spec.expected });

  const webFlag = await ensureMultivariateFlag(project.id, app.flag, `fs-web-experiments version: ${app.experiment.hypothesis}`, app.control, app.variations);
  const sdkFlag = await ensureMultivariateFlag(project.id, app.sdk.flag, `Official SDK version: ${app.experiment.hypothesis}`, app.sdk.control, [app.sdk.variation]);
  const webExperiment = await ensureExperiment(envKey, webFlag, { name: `${app.experiment.name} — fs-web-experiments`, hypothesis: app.experiment.hypothesis, control: app.control, metrics, fresh: true });
  const sdkExperiment = await ensureExperiment(envKey, sdkFlag, { name: `${app.experiment.name} — official SDK`, hypothesis: app.experiment.hypothesis, control: app.sdk.control, metrics, fresh: true });

  const visitors = Number(flagValue('--visitors') ?? app.visitors);
  const seed = Number(flagValue('--seed') ?? app.seed);
  const run = `${Date.now().toString(36)}_${seed.toString(36)}`;

  step(`Official SDK: ${visitors} simulated visitors`);
  const sdkRun = await runSdkPipeline(app, envKey, visitors, seed, run);
  step(`  sent ${sdkRun.exposures} exposures and ${sdkRun.conversions} conversions${sdkRun.notInExperiment ? `; ${sdkRun.notInExperiment} not enrolled` : ''}`);
  step(`fs-web-experiments: the same ${visitors} simulated people`);
  const webRun = await runScriptPipeline(app, envKey, visitors, seed, run);
  step(`  Flagsmith accepted ${webRun.accepted}/${webRun.sent} events${webRun.notInExperiment ? `; ${webRun.notInExperiment} not enrolled` : ''}`);

  step('Asking Flagsmith to compute both results');
  await sleep(3000); // let every event's timestamp fall into the past
  const [sdkRes, webRes] = await Promise.all([fetchResults(envKey, sdkExperiment.id), fetchResults(envKey, webExperiment.id)]);
  const variantKey = app.variations[0].key;
  const sdk = summarise(variantKey, sdkRes.latest, sdkRes.metrics);
  const web = summarise(variantKey, webRes.latest, webRes.metrics);
  if (!sdk || !web) throw new Error('Flagsmith returned no results yet; try again in a minute.');

  const rows = app.metrics.map((spec) => row(spec, sdk.metrics[spec.name], web.metrics[spec.name]));
  console.log(`  Exposed  official SDK: ${JSON.stringify(sdk.exposures)}   fs-web-experiments: ${JSON.stringify(web.exposures)}`);
  for (const r of rows) {
    console.log(`  ${r.metric} (${r.role})`);
    console.log(`    official SDK        ${r.sdk.control} -> ${r.sdk.variant}  lift ${r.sdk.lift}  [${r.sdk.ci}]  ${r.sdk.verdict}`);
    console.log(`    fs-web-experiments  ${r.web.control} -> ${r.web.variant}  lift ${r.web.lift}  [${r.web.ci}]  ${r.web.verdict}`);
    console.log(
      `    difference within sampling noise: ${r.within_noise == null ? 'n/a' : r.within_noise ? 'yes' : 'NO'} (z = ${r.z}); same conclusion: ${r.same_verdict ? 'yes' : 'no'}`
    );
  }
  const report = {
    app: app.id,
    title: app.title,
    no_code: app.noCode,
    run: { visitors, seed, run, sdk: sdkRun, fs_web_experiments: webRun },
    official_sdk: { experiment_id: sdkExperiment.id, ...sdk },
    fs_web_experiments: { experiment_id: webExperiment.id, ...web },
    comparison: rows,
  };
  await mkdir(RESULTS_DIR, { recursive: true });
  await writeFile(path.join(RESULTS_DIR, `${app.id}.json`), JSON.stringify(report, null, 2) + '\n');
  return report;
}

async function writeMarkdown() {
  const files = (await readdir(RESULTS_DIR)).filter((f) => f.endsWith('.json')).sort();
  const reports = (await Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(RESULTS_DIR, f), 'utf8'))))).filter(
    (r) => r.official_sdk && r.fs_web_experiments
  );
  const exposed = (e) => Object.entries(e).map(([k, v]) => `${k} ${v}`).join(', ');
  let md = '# Official SDK vs fs-web-experiments, live on self-hosted Flagsmith\n\n';
  md +=
    'Generated by `npm run compare`. Both pipelines ran against the same self-hosted Flagsmith with the same ' +
    'simulated people (each app\'s own behaviour model), and **Flagsmith Experimentation computed both results**; ' +
    'no numbers are stored or copied. Flagsmith assigns each pipeline\'s visitors independently, so exact numbers ' +
    'differ by sampling noise. The check is a two-sided z-test on the difference between the two lifts (standard ' +
    'errors from Flagsmith\'s 95% intervals): |z| < 1.96 means the pipelines agree within sampling noise. "Same ' +
    'conclusion" is shown too, but near a decision boundary it can flip by chance even when both pipelines are correct. ' +
    'The exact, noise-free proof that Flagsmith counts this script\'s events correctly is the end-to-end test ' +
    '(test/E2E-REPORT.md).\n';
  for (const r of reports) {
    md += `\n## ${r.title}\n\n`;
    md += `- ${r.run.visitors} simulated people per pipeline (seed ${r.run.seed}). Results as of ${r.fs_web_experiments.as_of}.\n`;
    md += `- Exposed: official SDK ${exposed(r.official_sdk.exposures)}; fs-web-experiments ${exposed(r.fs_web_experiments.exposures)}.\n`;
    md += `- fs-web-experiments events accepted by Flagsmith: ${r.run.fs_web_experiments.accepted}/${r.run.fs_web_experiments.sent}.\n`;
    md += `- ${r.no_code ? 'The variation is fully no-code: it only changes what the page shows.' : 'The variation changes prices the app charges, so in production the app must read the variant (window.fswe.variants or the SDK); this run checks exposures and events.'}\n\n`;
    md += '| Metric | Pipeline | Control | Variation | Lift | 95% interval | Chance to beat control | Conclusion |\n|---|---|---|---|---|---|---|---|\n';
    for (const c of r.comparison) {
      md += `| ${c.metric} (${c.role}) | Official SDK | ${c.sdk.control} | ${c.sdk.variant} | ${c.sdk.lift} | ${c.sdk.ci} | ${c.sdk.chance} | ${c.sdk.verdict} |\n`;
      md += `| | fs-web-experiments | ${c.web.control} | ${c.web.variant} | ${c.web.lift} | ${c.web.ci} | ${c.web.chance} | ${c.web.verdict} |\n`;
    }
    md += '\n';
    for (const c of r.comparison) {
      md += `- **${c.metric}**: difference between the pipelines within sampling noise: ${c.within_noise == null ? 'n/a' : c.within_noise ? 'yes' : '**no**'} (z = ${c.z}); same conclusion: ${c.same_verdict ? 'yes' : 'no'}.\n`;
    }
  }
  await writeFile(path.join(ROOT, 'compare', 'RESULTS.md'), md);
  step('Wrote compare/RESULTS.md');
}

async function main() {
  await waitForFlagsmith();
  await ensureLogin();
  const reports = [];
  for (const app of selected) reports.push(await runApp(app));
  await writeMarkdown();
  const rows = reports.flatMap((r) => r.comparison);
  const same = rows.filter((r) => r.same_verdict).length;
  const noise = rows.filter((r) => r.within_noise).length;
  console.log(`\nWithin sampling noise on ${noise}/${rows.length} metrics; same conclusion on ${same}/${rows.length}.`);
}

main().catch((err) => {
  console.error(`\nCompare failed: ${err.message}`);
  process.exit(1);
});
