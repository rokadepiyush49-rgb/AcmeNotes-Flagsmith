// The demo's experiments, defined once and used by scripts/setup.mjs (Development
// environment) and test/e2e.mjs (its own E2E environment).
import {
  call,
  asList,
  step,
  findOrCreate,
  ensureEnvironment,
  ensureFlagsmithDatabaseWarehouse,
  ensureMultivariateFlag,
  ensureStandardFlag,
  ensureMetric,
  ensureExperiment,
} from './admin.mjs';

export const ORG_NAME = 'Web Experiments Demo';
export const PROJECT_NAME = 'Acme Eats website';
const HOME = ['/', '/index.html'];

// A/B test on the home page promo card: "express delivery" (control) vs "free delivery".
export const PROMO = {
  flag: 'web_home_promo',
  variationKey: 'free_delivery',
  control: { pages: HOME, changes: [] },
  variation: {
    pages: HOME,
    changes: [
      { selector: '#hero-title', text: 'Free delivery on your first 3 orders' },
      { selector: '#hero-subtitle', text: 'No minimum order. Hot food at your door in 15 minutes.' },
      { selector: '#hero-cta', text: 'CLAIM FREE DELIVERY', style: { background: '#1a9f53' } },
      { selector: '#deal-toggle', hide: true },
    ],
  },
};

// Split-URL test: half of visitors get the photo-first menu at /restaurant-b.html.
export const MENU = {
  flag: 'web_restaurant_menu',
  variationKey: 'photo_menu',
  control: { pages: ['/restaurant.html'] },
  variation: { pages: ['/restaurant.html'], redirect: '/restaurant-b.html' },
};

// No-code conversion goals: any ADD button click, and reaching the order-placed page.
export const GOALS = [
  { event: 'add_to_cart', click: '[data-cta="add"]' },
  { event: 'order_placed', page: '/thanks.html' },
];

// Personalization: a banner only for visitors who arrive from the weekend campaign.
export const BANNER = {
  flag: 'web_weekend_banner',
  segment: 'Weekend campaign visitors',
  campaign: 'weekend',
  value: (text) => ({
    changes: [{ selector: '.shell', position: 'afterbegin', insertHtml: `<div class="campaign-banner">${text}</div>` }],
  }),
  text: '🎉 Weekend feast: flat ₹125 off with code FEAST125',
};

/** The banner flag's segment override in one environment (created if missing). */
export async function ensureCampaignBanner(projectId, envId) {
  // A plain remote-config flag, off by default, switched on only for a segment:
  // rule-based personalization with no code (utm_campaign is collected automatically).
  const feature = await ensureStandardFlag(
    projectId,
    BANNER.flag,
    `Personalization: banner for visitors who arrive with ?utm_campaign=${BANNER.campaign}`,
    BANNER.value(BANNER.text),
    false
  );
  const segment = await findOrCreate(
    `/projects/${projectId}/segments/`,
    (s) => s.name === BANNER.segment,
    `/projects/${projectId}/segments/`,
    {
      name: BANNER.segment,
      project: projectId,
      rules: [
        {
          type: 'ALL',
          rules: [{ type: 'ANY', rules: [], conditions: [{ property: 'utm_campaign', operator: 'EQUAL', value: BANNER.campaign }] }],
          conditions: [],
        },
      ],
    },
    `segment "${BANNER.segment}"`
  );
  const overrides = asList(await call('GET', `/features/feature-segments/?environment=${envId}&feature=${feature.id}`));
  let featureSegment = overrides.find((o) => o.segment === segment.id);
  if (!featureSegment) {
    featureSegment = await call('POST', '/features/feature-segments/', { feature: feature.id, segment: segment.id, environment: envId });
    await call('POST', '/features/featurestates/', {
      feature: feature.id,
      environment: envId,
      feature_segment: featureSegment.id,
      enabled: true,
      feature_state_value: { type: 'unicode', string_value: JSON.stringify(BANNER.value(BANNER.text)) },
    });
    step(`Turned ${BANNER.flag} on for the "${BANNER.segment}" segment`);
  }
  return { feature, segment, featureSegment };
}

/**
 * Creates (or reuses) everything the demo needs in one environment.
 * fresh: true starts new experiment runs, so results only count new traffic.
 */
export async function provisionDemo(environmentName, { fresh = false } = {}) {
  const { project, environment } = await ensureEnvironment(ORG_NAME, PROJECT_NAME, environmentName);
  const envKey = environment.api_key;
  await ensureFlagsmithDatabaseWarehouse(envKey);

  const promo = await ensureMultivariateFlag(project.id, PROMO.flag, 'A/B test: home promo card, express delivery vs free delivery', PROMO.control, [
    { key: PROMO.variationKey, value: PROMO.variation },
  ]);
  const menu = await ensureMultivariateFlag(
    project.id,
    MENU.flag,
    'Split-URL test: send half of visitors to the photo-first menu at /restaurant-b.html',
    MENU.control,
    [{ key: MENU.variationKey, value: MENU.variation }]
  );
  await ensureStandardFlag(project.id, 'web_goals', 'Conversion goals for fs-web-experiments', GOALS, true);

  const addToCart = await ensureMetric(envKey, { name: 'Added to cart', event: 'add_to_cart', aggregation: 'occurrence', direction: 'up', description: 'Clicked ADD on a dish' });
  const orderPlaced = await ensureMetric(envKey, { name: 'Order placed', event: 'order_placed', aggregation: 'occurrence', direction: 'up', description: 'Reached the order-placed page' });

  const promoExperiment = await ensureExperiment(envKey, promo, {
    name: 'Home promo: free delivery vs express',
    hypothesis: 'Offering free delivery on the first 3 orders gets more visitors to place an order than promising 15-minute delivery.',
    control: PROMO.control,
    metrics: [
      { id: orderPlaced.id, expected_direction: 'increase' },
      { id: addToCart.id, expected_direction: 'increase' },
    ],
    fresh,
  });
  const menuExperiment = await ensureExperiment(envKey, menu, {
    name: 'Restaurant menu: photo-first layout (split URL)',
    hypothesis: 'A photo-first menu with bestseller tags gets more visitors to add a dish to their cart.',
    control: MENU.control,
    metrics: [
      { id: addToCart.id, expected_direction: 'increase' },
      { id: orderPlaced.id, expected_direction: 'increase' },
    ],
    fresh,
  });

  let banner = null;
  try {
    banner = await ensureCampaignBanner(project.id, environment.id);
  } catch (err) {
    console.warn(`! Skipped the personalization example: ${err.message}`);
  }
  return { project, environment, envKey, promoExperiment, menuExperiment, banner };
}
