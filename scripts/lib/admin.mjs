// Small client for the self-hosted Flagsmith Admin API (Node 18+, no dependencies).
// Shared by scripts/setup.mjs and compare/run.mjs.
import { readFile, appendFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENV_FILE = path.join(ROOT, '.env');

async function loadEnv() {
  const env = {};
  try {
    for (const line of (await readFile(ENV_FILE, 'utf8')).split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  } catch {
    /* no .env yet */
  }
  return env;
}

const env = await loadEnv();
export const setting = (key, fallback) => process.env[key] || env[key] || fallback;
export const BASE = setting('FLAGSMITH_URL', `http://localhost:${setting('FLAGSMITH_PORT', '8000')}`).replace(/\/$/, '');
export const API = `${BASE}/api/v1`;
export const DEMO_URL = `http://localhost:${setting('DEMO_PORT', '8080')}`;

let token = null;
export const step = (msg) => console.log(`• ${msg}`);
export const asList = (data) => (Array.isArray(data) ? data : (data && data.results) || []);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Calls the API. Admin calls use the login token; pass { environmentKey } for SDK endpoints. */
export async function call(method, url, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (opts.environmentKey) headers['X-Environment-Key'] = opts.environmentKey;
  else if (token) headers.Authorization = `Token ${token}`;
  const res = await fetch(url.startsWith('http') ? url : API + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok && !(opts.allow || []).includes(res.status)) {
    const detail = typeof data === 'string' ? data.slice(0, 400) : JSON.stringify(data);
    const err = new Error(`${method} ${url} -> HTTP ${res.status}: ${detail}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function waitForFlagsmith() {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health/liveness/`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(2000);
  }
  throw new Error(`Flagsmith did not come up at ${BASE}. Is "docker compose up -d" running?`);
}

/** Logs in with ADMIN_EMAIL / ADMIN_PASSWORD from .env, creating that local user on first run. */
export async function ensureLogin() {
  let email = setting('ADMIN_EMAIL', '');
  let password = setting('ADMIN_PASSWORD', '');
  if (!email || !password) {
    email = 'admin@web-experiments.test';
    password = randomBytes(15).toString('base64url') + 'Aa1!';
    await appendFile(ENV_FILE, `\nADMIN_EMAIL=${email}\nADMIN_PASSWORD=${password}\n`);
    step('Generated a local admin login and saved it to .env');
  }
  try {
    const data = await call('POST', '/auth/login/', { email, password });
    if (data && data.key) return (token = data.key);
  } catch (err) {
    if (err.status !== 400 && err.status !== 401 && err.status !== 403) throw err;
  }
  const data = await call('POST', '/auth/users/', {
    email,
    password,
    re_password: password,
    first_name: 'Demo',
    last_name: 'Admin',
  });
  if (data && data.key) {
    step(`Created the local admin user (${email}); the password is in .env`);
    return (token = data.key);
  }
  const login = await call('POST', '/auth/login/', { email, password });
  return (token = login.key);
}

export async function findOrCreate(listUrl, match, createUrl, body, label) {
  const existing = asList(await call('GET', listUrl)).find(match);
  if (existing) return existing;
  const created = await call('POST', createUrl, body);
  step(`Created ${label}`);
  return created;
}

/** Organisation > project > environment, created on first run. Returns the environment. */
export async function ensureEnvironment(orgName, projectName, environmentName) {
  const org = await findOrCreate('/organisations/', (o) => o.name === orgName, '/organisations/', { name: orgName }, `organisation "${orgName}"`);
  const project = await findOrCreate(
    `/projects/?organisation=${org.id}`,
    (p) => p.name === projectName,
    '/projects/',
    { name: projectName, organisation: org.id },
    `project "${projectName}"`
  );
  const environment = await findOrCreate(
    `/environments/?project=${project.id}`,
    (e) => e.name === environmentName,
    '/environments/',
    { name: environmentName, project: project.id },
    `environment "${environmentName}"`
  );
  return { org, project, environment };
}

/** Store experiment events in Flagsmith's own Postgres (self-hosted "Flagsmith database" mode). */
export async function ensureFlagsmithDatabaseWarehouse(envKey) {
  const warehouses = asList(await call('GET', `/environments/${envKey}/warehouse-connections/`));
  if (warehouses.length) return;
  await call('POST', `/environments/${envKey}/warehouse-connections/`, {
    warehouse_type: 'postgres',
    config: { source: 'flagsmith_database' },
  });
  step('Enabled the "Flagsmith database" warehouse (events are stored in Flagsmith\'s Postgres)');
}

/** A multivariate flag whose control is `control` and whose variations are [{ key, value }]. */
export async function ensureMultivariateFlag(projectId, name, description, control, variations) {
  const features = asList(await call('GET', `/projects/${projectId}/features/?page_size=999`));
  let feature = features.find((f) => f.name === name);
  if (!feature) {
    feature = await call('POST', `/projects/${projectId}/features/`, {
      name,
      description,
      type: 'MULTIVARIATE',
      default_enabled: true,
      initial_value: JSON.stringify(control),
    });
    step(`Created flag ${name}`);
  }
  const optionsUrl = `/projects/${projectId}/features/${feature.id}/mv-options/`;
  const existing = asList(await call('GET', optionsUrl));
  const options = [];
  for (const variation of variations) {
    let option = existing.find((o) => o.key === variation.key);
    if (!option) {
      option = await call('POST', optionsUrl, {
        feature: feature.id,
        type: 'unicode',
        string_value: JSON.stringify(variation.value),
        default_percentage_allocation: 0,
        key: variation.key,
      });
      step(`Added variation "${variation.key}" to ${name}`);
    }
    options.push(option);
  }
  return { feature, options };
}

export async function ensureStandardFlag(projectId, name, description, value, enabled) {
  const features = asList(await call('GET', `/projects/${projectId}/features/?page_size=999`));
  const feature = features.find((f) => f.name === name);
  if (feature) return feature;
  const created = await call('POST', `/projects/${projectId}/features/`, {
    name,
    description,
    type: 'STANDARD',
    default_enabled: enabled,
    initial_value: JSON.stringify(value),
  });
  step(`Created flag ${name}`);
  return created;
}

/** spec: { name, event, aggregation, direction, description } — matched by name. */
export async function ensureMetric(envKey, spec) {
  const metrics = asList(await call('GET', `/environments/${envKey}/experiment-metrics/`));
  const existing = metrics.find((m) => m.name === spec.name);
  if (existing) return existing;
  const created = await call('POST', `/environments/${envKey}/experiment-metrics/`, {
    name: spec.name,
    description: spec.description || '',
    aggregation: spec.aggregation,
    direction: spec.direction,
    definition: { version: 1, event: spec.event },
  });
  step(`Created metric "${spec.name}" (event ${spec.event}, ${spec.aggregation})`);
  return created;
}

/**
 * Creates and starts an experiment on a multivariate flag (100% rollout, even split).
 * metrics: [{ id, expected_direction }], primary first. With fresh: true, any running
 * experiment on the flag is completed first, so results start from a clean window.
 */
export async function ensureExperiment(envKey, { feature, options }, { name, hypothesis, control, metrics, fresh }) {
  const experiments = asList(await call('GET', `/environments/${envKey}/experiments/`));
  const sameFeature = (e) => e.feature === feature.id || (e.feature && e.feature.id === feature.id);
  let experiment = experiments.find((e) => sameFeature(e) && e.status !== 'completed');
  if (experiment && fresh) {
    if (experiment.status === 'running' || experiment.status === 'paused') {
      await call('POST', `/environments/${envKey}/experiments/${experiment.id}/complete/`, { rollout_decision: 'control' });
    } else {
      await call('DELETE', `/environments/${envKey}/experiments/${experiment.id}/`, undefined, { allow: [404] });
    }
    step(`Closed the previous "${experiment.name}" run`);
    experiment = null;
  }
  if (!experiment) {
    const share = 100 / (options.length + 1);
    experiment = await call('POST', `/environments/${envKey}/experiments/`, {
      feature: feature.id,
      name,
      hypothesis,
      metrics: metrics.map((m) => ({ metric: m.id, expected_direction: m.expected_direction })),
      experiment_rollout: {
        enabled: true,
        rollout_percentage: 100,
        feature_state_value: { type: 'string', value: JSON.stringify(control) },
        multivariate_feature_state_values: options.map((o) => ({ multivariate_feature_option: o.id, percentage_allocation: share })),
      },
    });
    step(`Created experiment "${name}"`);
  }
  if (experiment.status !== 'running') {
    await call('POST', `/environments/${envKey}/experiments/${experiment.id}/start/`, {});
    step(`Started experiment "${name}"`);
  }
  return experiment;
}

/** Asks Flagsmith to recompute an experiment's results and returns them. */
export async function fetchResults(envKey, experimentId) {
  const base = `/environments/${envKey}/experiments/${experimentId}`;
  const requested = Date.now();
  for (const part of ['exposures', 'results']) {
    await call('POST', `${base}/${part}/refresh/`, undefined, { allow: [400, 429] });
  }
  let latest = null;
  for (let i = 0; i < 60; i++) {
    latest = (await call('GET', `${base}/results/`)).results;
    if (latest && latest.as_of && new Date(latest.as_of).getTime() >= requested - 1000) break;
    await sleep(1000);
  }
  const metrics = asList(await call('GET', `${base}/metrics/`));
  return { latest, metrics };
}
