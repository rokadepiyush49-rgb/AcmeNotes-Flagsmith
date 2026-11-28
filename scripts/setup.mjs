#!/usr/bin/env node
/**
 * One-command demo setup for Flagsmith Web Experiments (Node 18+, no dependencies).
 *
 * Against your self-hosted Flagsmith it creates, or reuses on re-runs:
 *   - a local admin login (saved to .env), organisation, project and environment
 *   - the "Flagsmith database" warehouse, so the API stores experiment events
 *   - web_* flags for a home promo A/B test and a split-URL menu test, plus web_goals
 *   - metrics and two running experiments
 *   - a personalization example: a banner for visitors from ?utm_campaign=weekend
 * and writes demo/env.js so the demo site talks to that environment.
 *
 *   docker compose up -d && npm run setup
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT,
  BASE,
  API,
  DEMO_URL,
  call,
  asList,
  step,
  waitForFlagsmith,
  ensureLogin,
  findOrCreate,
  ensureEnvironment,
  ensureFlagsmithDatabaseWarehouse,
  ensureMultivariateFlag,
  ensureStandardFlag,
  ensureMetric,
  ensureExperiment,
} from './lib/admin.mjs';

// ---- What the demo experiments change ---------------------------------------------------------

const HOME = ['/', '/index.html'];

// A/B test on the home page promo card: "express delivery" (control) vs "free delivery".
const PROMO_CONTROL = { pages: HOME, changes: [] };
const PROMO_VARIANT = {
  pages: HOME,
  changes: [
    { selector: '#hero-title', text: 'Free delivery on your first 3 orders' },
    { selector: '#hero-subtitle', text: 'No minimum order. Hot food at your door in 15 minutes.' },
    { selector: '#hero-cta', text: 'CLAIM FREE DELIVERY', style: { background: '#1a9f53' } },
    { selector: '#deal-toggle', hide: true },
  ],
};

// Split-URL test: half of visitors get the photo-first menu at /restaurant-b.html.
const MENU_CONTROL = { pages: ['/restaurant.html'] };
const MENU_VARIANT = { pages: ['/restaurant.html'], redirect: '/restaurant-b.html' };

// No-code conversion goals: any ADD button click, and reaching the order-placed page.
const GOALS = [
  { event: 'add_to_cart', click: '[data-cta="add"]' },
  { event: 'order_placed', page: '/thanks.html' },
];

// Personalization: a banner only for visitors who arrive from the weekend campaign.
const BANNER = {
  changes: [
    {
      selector: '.shell',
      position: 'afterbegin',
      insertHtml: '<div class="campaign-banner">🎉 Weekend feast: flat ₹125 off with code FEAST125</div>',
    },
  ],
};

async function ensureCampaignBanner(projectId, envId) {
  // A plain remote-config flag, off by default, switched on only for a segment:
  // rule-based personalization with no code (utm_campaign is collected automatically).
  const feature = await ensureStandardFlag(
    projectId,
    'web_weekend_banner',
    'Personalization: banner for visitors who arrive with ?utm_campaign=weekend',
    BANNER,
    false
  );
  const segment = await findOrCreate(
    `/projects/${projectId}/segments/`,
    (s) => s.name === 'Weekend campaign visitors',
    `/projects/${projectId}/segments/`,
    {
      name: 'Weekend campaign visitors',
      project: projectId,
      rules: [
        {
          type: 'ALL',
          rules: [{ type: 'ANY', rules: [], conditions: [{ property: 'utm_campaign', operator: 'EQUAL', value: 'weekend' }] }],
          conditions: [],
        },
      ],
    },
    'segment "Weekend campaign visitors"'
  );
  const overrides = asList(await call('GET', `/features/feature-segments/?environment=${envId}&feature=${feature.id}`));
  if (overrides.some((o) => o.segment === segment.id)) return;
  const featureSegment = await call('POST', '/features/feature-segments/', {
    feature: feature.id,
    segment: segment.id,
    environment: envId,
  });
  await call('POST', '/features/featurestates/', {
    feature: feature.id,
    environment: envId,
    feature_segment: featureSegment.id,
    enabled: true,
    feature_state_value: { type: 'unicode', string_value: JSON.stringify(BANNER) },
  });
  step('Turned web_weekend_banner on for the "Weekend campaign visitors" segment');
}

async function main() {
  step(`Waiting for Flagsmith at ${BASE}`);
  await waitForFlagsmith();
  await ensureLogin();

  const { project, environment } = await ensureEnvironment('Web Experiments Demo', 'Acme Eats website', 'Development');
  const envKey = environment.api_key;
  await ensureFlagsmithDatabaseWarehouse(envKey);

  const promo = await ensureMultivariateFlag(
    project.id,
    'web_home_promo',
    'A/B test: home promo card, express delivery vs free delivery',
    PROMO_CONTROL,
    [{ key: 'free_delivery', value: PROMO_VARIANT }]
  );
  const menu = await ensureMultivariateFlag(
    project.id,
    'web_restaurant_menu',
    'Split-URL test: send half of visitors to the photo-first menu at /restaurant-b.html',
    MENU_CONTROL,
    [{ key: 'photo_menu', value: MENU_VARIANT }]
  );
  await ensureStandardFlag(project.id, 'web_goals', 'Conversion goals for fs-web-experiments', GOALS, true);

  const addToCart = await ensureMetric(envKey, {
    name: 'Added to cart',
    event: 'add_to_cart',
    aggregation: 'occurrence',
    direction: 'up',
    description: 'Clicked ADD on a dish',
  });
  const orderPlaced = await ensureMetric(envKey, {
    name: 'Order placed',
    event: 'order_placed',
    aggregation: 'occurrence',
    direction: 'up',
    description: 'Reached the order-placed page',
  });

  await ensureExperiment(envKey, promo, {
    name: 'Home promo: free delivery vs express',
    hypothesis: 'Offering free delivery on the first 3 orders gets more visitors to place an order than promising 15-minute delivery.',
    control: PROMO_CONTROL,
    metrics: [
      { id: orderPlaced.id, expected_direction: 'increase' },
      { id: addToCart.id, expected_direction: 'increase' },
    ],
  });
  await ensureExperiment(envKey, menu, {
    name: 'Restaurant menu: photo-first layout (split URL)',
    hypothesis: 'A photo-first menu with bestseller tags gets more visitors to add a dish to their cart.',
    control: MENU_CONTROL,
    metrics: [
      { id: addToCart.id, expected_direction: 'increase' },
      { id: orderPlaced.id, expected_direction: 'increase' },
    ],
  });

  try {
    await ensureCampaignBanner(project.id, environment.id);
  } catch (err) {
    console.warn(`! Skipped the personalization example: ${err.message}`);
  }

  await writeFile(
    path.join(ROOT, 'demo', 'env.js'),
    `// Generated by \`npm run setup\`. Points the demo site at your local Flagsmith.\n` +
      `window.fsweConfig = ${JSON.stringify({ api: `${API}/`, environmentKey: envKey }, null, 2)};\n`
  );
  step('Wrote demo/env.js');

  console.log(`
Done.
  Demo site:          ${DEMO_URL}
  Visual editor:      ${DEMO_URL}/?fs_edit=1
  Flagsmith:          ${BASE}  (login saved in .env)
  Environment key:    ${envKey}
`);
}

main().catch((err) => {
  console.error(`\nSetup failed: ${err.message}`);
  process.exit(1);
});
