// RepairWise (Track 01) rebuilt as a no-code fs-web-experiments experiment.
//
// The audience model below is ported unchanged from RepairWise's scripts/simulate.mjs,
// simulator/model.json and flagsmith/seed/repair_scenario.json, so the no-code run sees
// the same simulated people (same seed => same person for each visitor number).

const SCENARIO = {
  repair: { price: 189, warranty_months: 6, ready: 'Today, in about 2 hours' },
  replace: { price: 749, warranty_months: 12, ready: 'Next-day delivery' },
  impact: { ewaste_avoided_g: 190 },
};

const MODEL = {
  reach_quote_rate: 0.9,
  people: { price_sensitivity: [0.5, 1.5], eco_concern: [0, 1], impatience: [0, 1] },
  utility: {
    repair_base: 0.6,
    replace_base: 0,
    later_base: -0.8,
    price_per_100: -0.35,
    warranty_per_year: 0.3,
    ewaste_per_100g: 0.25,
    comparison_overload: 0.1,
  },
  control_replace_price_awareness: 0.5,
};

const EVENTS = { repair: 'repair_chosen', replace: 'replace_chosen', later: 'quote_abandoned' };

function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawPerson(random) {
  const between = ([min, max]) => min + (max - min) * random();
  return {
    price_sensitivity: between(MODEL.people.price_sensitivity),
    eco_concern: between(MODEL.people.eco_concern),
    impatience: between(MODEL.people.impatience),
  };
}

function choose(random, person, layout) {
  const u = MODEL.utility;
  const comparison = layout === 'comparison';
  const priceUtility = (price) => u.price_per_100 * person.price_sensitivity * (price / 100);
  const replacePriceWeighed = comparison
    ? SCENARIO.replace.price
    : SCENARIO.replace.price * MODEL.control_replace_price_awareness;
  const utilities = {
    repair:
      u.repair_base +
      priceUtility(SCENARIO.repair.price) +
      (comparison ? u.ewaste_per_100g * person.eco_concern * (SCENARIO.impact.ewaste_avoided_g / 100) : 0),
    replace:
      u.replace_base +
      priceUtility(replacePriceWeighed) +
      (comparison ? u.warranty_per_year * ((SCENARIO.replace.warranty_months - SCENARIO.repair.warranty_months) / 12) : 0),
    later: u.later_base + (comparison ? u.comparison_overload * person.impatience : 0),
  };
  const weights = Object.entries(utilities).map(([option, value]) => [option, Math.exp(value)]);
  const total = weights.reduce((sum, [, w]) => sum + w, 0);
  let roll = random() * total;
  for (const [option, w] of weights) {
    roll -= w;
    if (roll <= 0) return option;
  }
  return weights.at(-1)[0];
}

// What the no-code variation does on the real RepairWise page: the app always renders the
// price-only quote, and the variation adds the repair-vs-replace table under the heading.
// Exposure waits for the quote (trigger), exactly like RepairWise's getExperimentFlag call.
const QUOTE = '.screen.quote';
const COMPARISON_TABLE =
  '<table class="fswe-compare"><thead><tr><th></th><th>Repair the screen</th><th>Buy a new phone</th></tr></thead><tbody>' +
  `<tr><th>Cost</th><td>$${SCENARIO.repair.price}</td><td>$${SCENARIO.replace.price}</td></tr>` +
  `<tr><th>Warranty</th><td>${SCENARIO.repair.warranty_months} months</td><td>${SCENARIO.replace.warranty_months} months</td></tr>` +
  `<tr><th>Ready</th><td>${SCENARIO.repair.ready}</td><td>${SCENARIO.replace.ready}</td></tr>` +
  `<tr><th>E-waste avoided</th><td>${SCENARIO.impact.ewaste_avoided_g} g</td><td>None</td></tr>` +
  '</tbody></table>';

export default {
  id: 'repairwise',
  title: 'RepairWise: does a repair-vs-replace comparison get more people to repair?',
  environment: 'RepairWise simulation',
  flag: 'web_repair_quote',
  // The hand-coded version, as RepairWise built it: a plain multivariate flag read with the SDK.
  sdk: { flag: 'sdk_repair_quote', control: 'price_only', variation: { key: 'comparison', value: 'comparison' } },
  visitors: 600,
  seed: 2026,
  noCode: true,
  control: { pages: ['/'], trigger: QUOTE, changes: [] },
  variations: [
    {
      key: 'comparison',
      value: {
        pages: ['/'],
        trigger: QUOTE,
        css: '.fswe-compare{width:100%;border-collapse:collapse;margin:12px 0}.fswe-compare th,.fswe-compare td{padding:8px;border-bottom:1px solid #e5e7eb;text-align:left}',
        changes: [{ selector: `${QUOTE} h2`, position: 'afterend', insertHtml: COMPARISON_TABLE }],
      },
    },
  ],
  experiment: {
    name: 'Repair quote: comparison vs price only',
    hypothesis:
      'Showing a repair-vs-replace comparison instead of the repair price alone increases the share of people who choose to repair, without increasing abandonment.',
  },
  metrics: [
    { role: 'primary', name: 'Repair chosen', event: 'repair_chosen', aggregation: 'occurrence', direction: 'up', expected: 'increase' },
    { role: 'guardrail', name: 'Quote abandoned', event: 'quote_abandoned', aggregation: 'occurrence', direction: 'down', expected: 'not_increase' },
    { role: 'informational', name: 'Replace chosen', event: 'replace_chosen', aggregation: 'occurrence', direction: 'informational', expected: 'decrease' },
  ],

  /** One simulated person (same index + seed = same person in both pipelines), given their variant. */
  visit({ index, seed, variant }) {
    const random = prng(Math.imul(seed ^ 0x9e3779b9, index + 1));
    const person = drawPerson(random);
    const reachesQuote = random() < MODEL.reach_quote_rate;
    if (!reachesQuote) return { exposed: false, events: [], outcome: 'bounced' };
    const layout = variant === 'comparison' ? 'comparison' : 'price_only';
    const outcome = choose(random, person, layout);
    return { exposed: true, events: [{ event: EVENTS[outcome] }], outcome };
  },
};
