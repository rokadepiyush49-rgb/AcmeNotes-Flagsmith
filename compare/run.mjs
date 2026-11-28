#!/usr/bin/env node
/**
 * Parity check against two real Flagsmith experiments (RepairWise and Slotwise, Track 01).
 *
 * For each app it:
 *   1. rebuilds the experiment as an fs-web-experiments experiment (a web_* flag whose
 *      variations are page changes) in a "Simulation" environment on your Flagsmith,
 *   2. sends the app's own simulated audience through fs-web-experiments' code path:
 *      identify, readFlags(), buildExposure() and buildEvent() from src/fs-web-experiments.js,
 *      posted to /api/v1/events exactly as the browser script posts them,
 *   3. asks Flagsmith to compute the results and puts them next to the results the
 *      original app recorded with the official Flagsmith SDK (compare/recorded.json).
 *
 *   npm run compare                      # both apps
 *   node compare/run.mjs repairwise      # one app; --visitors N --seed S to change the run
 *
 * The original apps' folders are never read or changed: their models are ported into compare/apps.
 */
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT,
  call,
  step,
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
const verdict = (m) => (m.ci_low > 0 ? 'higher' : m.ci_high < 0 ? 'lower' : 'no clear difference');

async function simulate(app, envKey, visitors, seed) {
  const run = `${Date.now().toString(36)}_${seed.toString(36)}`;
  const cfg = { prefix: 'web_', goalsFlag: 'web_goals' };
  const events = [];
  const tally = {};
  let notInExperiment = 0;
  let next = 0;

  async function visitor(index) {
    const identifier = `sim_${run}_${index}`;
    // Exactly what fs-web-experiments does in the browser: identify with traits, read web_* flags.
    const body = await call(
      'POST',
      '/identities/',
      { identifier, traits: [{ trait_key: 'device', trait_value: 'desktop' }] },
      { environmentKey: envKey }
    );
    const flag = fswe.readFlags(body.flags, cfg).find((f) => f.name === app.flag);
    if (!flag || !flag.inExperiment) {
      notInExperiment++;
      return;
    }
    const result = app.visit({ index, seed, identifier, variant: flag.variant });
    const t = (tally[flag.variant] ??= {});
    t[result.outcome] = (t[result.outcome] ?? 0) + 1;
    if (!result.exposed) return; // never reached the trigger element, so never exposed
    // Real time of the visit: Flagsmith only counts events up to when it computes results.
    const ts = Date.now();
    events.push(fswe.buildExposure(flag, identifier, '/', ts));
    result.events.forEach((e, i) =>
      events.push(fswe.buildEvent(e.event, identifier, { value: e.value, page: '/' }, ts + 1 + i))
    );
  }

  await Promise.all(
    Array.from({ length: 10 }, async () => {
      while (next < visitors) await visitor(next++);
    })
  );

  let accepted = 0;
  for (let i = 0; i < events.length; i += 50) {
    const res = await call('POST', '/events', { events: events.slice(i, i + 50) }, { environmentKey: envKey });
    accepted += res.accepted;
  }
  return { run, tally, notInExperiment, sent: events.length, accepted };
}

function summarise(app, latest, attached) {
  const payload = latest && latest.payload;
  if (!payload) return null;
  const variantKey = app.variations[0].key;
  const metrics = {};
  for (const m of payload.metrics || []) {
    const meta = attached.find((a) => a.metric === m.metric_id);
    const name = meta ? meta.metric_name : `metric ${m.metric_id}`;
    const c = m.variants.control || { n: 0, sum: 0 };
    const v = m.variants[variantKey] || { n: 0, sum: 0 };
    const inf = (m.inference || {})[variantKey];
    metrics[name] = {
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

function compareMetric(spec, recorded, nocode) {
  const rate = ([sum, n]) => (n ? sum / n : 0);
  const fmt = spec.aggregation === 'mean' ? (x) => `₹${x.toFixed(2)}` : pct;
  const consistent =
    recorded.lift != null &&
    nocode.lift != null &&
    nocode.lift >= recorded.ci_low &&
    nocode.lift <= recorded.ci_high &&
    recorded.lift >= nocode.ci_low &&
    recorded.lift <= nocode.ci_high;
  return {
    metric: spec.name,
    role: spec.role,
    sdk: { control: fmt(rate(recorded.control)), variant: fmt(rate(recorded.variant)), lift: signed(recorded.lift), ci: `${signed(recorded.ci_low)} to ${signed(recorded.ci_high)}`, chance: pct(recorded.chance_to_win), verdict: verdict(recorded) },
    nocode: { control: fmt(rate(nocode.control)), variant: fmt(rate(nocode.variant)), lift: signed(nocode.lift), ci: `${signed(nocode.ci_low)} to ${signed(nocode.ci_high)}`, chance: pct(nocode.chance_to_win), verdict: verdict(nocode) },
    same_verdict: verdict(recorded) === verdict(nocode),
    lifts_consistent: consistent,
  };
}

async function runApp(app, recordedAll) {
  console.log(`\n=== ${app.title}`);
  // Flagsmith's free subscription allows one project per organisation, so the parity
  // checks get their own organisation and project, with one environment per app.
  const { project, environment } = await ensureEnvironment('Parity checks', 'Track 01 parity', app.environment);
  const envKey = environment.api_key;
  await ensureFlagsmithDatabaseWarehouse(envKey);
  const flag = await ensureMultivariateFlag(project.id, app.flag, app.experiment.hypothesis, app.control, app.variations);
  const metrics = [];
  for (const spec of app.metrics) {
    const metric = await ensureMetric(envKey, spec);
    metrics.push({ id: metric.id, expected_direction: spec.expected });
  }
  const experiment = await ensureExperiment(envKey, flag, {
    name: app.experiment.name,
    hypothesis: app.experiment.hypothesis,
    control: app.control,
    metrics,
    fresh: true,
  });

  const visitors = Number(flagValue('--visitors') ?? app.visitors);
  const seed = Number(flagValue('--seed') ?? app.seed);
  step(`Sending ${visitors} simulated visitors through fs-web-experiments' event pipeline`);
  const sim = await simulate(app, envKey, visitors, seed);
  step(`Flagsmith accepted ${sim.accepted}/${sim.sent} events${sim.notInExperiment ? `, ${sim.notInExperiment} visitors not in the experiment` : ''}`);

  step('Asking Flagsmith to compute the results');
  await new Promise((r) => setTimeout(r, 3000)); // let every event's timestamp fall into the past
  const { latest, metrics: attached } = await fetchResults(envKey, experiment.id);
  const nocode = summarise(app, latest, attached);
  if (!nocode) throw new Error('Flagsmith returned no results yet; try again in a minute.');

  const recorded = recordedAll[app.id];
  const rows = app.metrics.map((spec) => compareMetric(spec, recorded.metrics[spec.name], nocode.metrics[spec.name]));
  const report = {
    app: app.id,
    title: app.title,
    no_code: app.noCode,
    run: { ...sim, visitors, seed, experiment_id: experiment.id, as_of: nocode.as_of },
    recorded: { source: recorded.source, exposures: recorded.exposures, srm_p_value: recorded.srm_p_value },
    fs_web_experiments: { exposures: nocode.exposures, srm_p_value: nocode.srm_p_value },
    comparison: rows,
  };

  console.log(`  Exposed  SDK: ${JSON.stringify(recorded.exposures)}   fs-web-experiments: ${JSON.stringify(nocode.exposures)}`);
  for (const r of rows) {
    console.log(`  ${r.metric} (${r.role})`);
    console.log(`    SDK (recorded)      ${r.sdk.control} -> ${r.sdk.variant}  lift ${r.sdk.lift}  [${r.sdk.ci}]  ${r.sdk.verdict}`);
    console.log(`    fs-web-experiments  ${r.nocode.control} -> ${r.nocode.variant}  lift ${r.nocode.lift}  [${r.nocode.ci}]  ${r.nocode.verdict}`);
    console.log(`    same verdict: ${r.same_verdict ? 'yes' : 'NO'}, lifts inside each other's interval: ${r.lifts_consistent ? 'yes' : 'no'}`);
  }
  await mkdir(RESULTS_DIR, { recursive: true });
  await writeFile(path.join(RESULTS_DIR, `${app.id}.json`), JSON.stringify(report, null, 2) + '\n');
  return report;
}

async function writeMarkdown() {
  const files = (await readdir(RESULTS_DIR)).filter((f) => f.endsWith('.json')).sort();
  const reports = await Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(RESULTS_DIR, f), 'utf8'))));
  let md = '# Parity check: fs-web-experiments vs the official SDK\n\n';
  md +=
    'Each Track 01 experiment was rebuilt as an fs-web-experiments experiment and the same simulated audience ' +
    'was sent through the script\'s event pipeline. Both columns are **computed by Flagsmith Experimentation**; ' +
    'the SDK column is what the original app recorded. Visitors are assigned by Flagsmith independently in each ' +
    'run, so numbers differ by sampling noise: the check is whether Flagsmith reaches the same conclusion.\n\n';
  md += 'Regenerate with `npm run compare` (written by compare/run.mjs).\n';
  for (const r of reports) {
    md += `\n## ${r.title}\n\n`;
    md += `- Recorded with the official SDK: ${r.recorded.source}; exposed ${Object.entries(r.recorded.exposures).map(([k, v]) => `${k} ${v}`).join(', ')}.\n`;
    md += `- fs-web-experiments run: ${r.run.visitors} visitors (seed ${r.run.seed}), Flagsmith accepted ${r.run.accepted}/${r.run.sent} events; exposed ${Object.entries(r.fs_web_experiments.exposures).map(([k, v]) => `${k} ${v}`).join(', ')}` +
      `${r.fs_web_experiments.srm_p_value != null ? `; sample-ratio check p = ${r.fs_web_experiments.srm_p_value.toFixed(3)}` : ''}. Results as of ${r.run.as_of}.\n`;
    md += `- ${r.no_code ? 'The variation is fully no-code: it only changes what the page shows.' : 'The variation changes prices the app charges, so in production the app must read the variant; this run checks the event pipeline.'}\n\n`;
    md += '| Metric | Pipeline | Control | Variation | Lift | 95% interval | Chance to beat control | Conclusion |\n|---|---|---|---|---|---|---|---|\n';
    for (const c of r.comparison) {
      md += `| ${c.metric} (${c.role}) | Official SDK (recorded) | ${c.sdk.control} | ${c.sdk.variant} | ${c.sdk.lift} | ${c.sdk.ci} | ${c.sdk.chance} | ${c.sdk.verdict} |\n`;
      md += `| | fs-web-experiments | ${c.nocode.control} | ${c.nocode.variant} | ${c.nocode.lift} | ${c.nocode.ci} | ${c.nocode.chance} | ${c.nocode.verdict} |\n`;
    }
    md += '\n';
    for (const c of r.comparison) {
      md += `- **${c.metric}**: same conclusion: ${c.same_verdict ? 'yes' : '**no**'}; each lift inside the other run\'s interval: ${c.lifts_consistent ? 'yes' : 'no'}.\n`;
    }
  }
  await writeFile(path.join(ROOT, 'compare', 'RESULTS.md'), md);
  step('Wrote compare/RESULTS.md');
}

async function main() {
  await waitForFlagsmith();
  await ensureLogin();
  const recorded = JSON.parse(await readFile(path.join(ROOT, 'compare', 'recorded.json'), 'utf8'));
  for (const app of selected) await runApp(app, recorded);
  await writeMarkdown();
}

main().catch((err) => {
  console.error(`\nCompare failed: ${err.message}`);
  process.exit(1);
});
