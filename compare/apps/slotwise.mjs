// Slotwise (Track 01) run through fs-web-experiments' event pipeline.
//
// The audience model is ported unchanged from Slotwise's scripts/simulate.mjs,
// shared/model.js and experiment.config.json (simulation block).
//
// Unlike RepairWise, Slotwise's variation changes the price that is charged, which the
// checkout total and each order's contribution depend on. A page-only edit could show
// ₹15 while the app still charges ₹30, so in production this test needs the app to read
// the variant (window.fswe.variants or the SDK). The variation below shows what the
// no-code layer can change (fee labels and rider chips); the comparison here checks that
// fs-web-experiments' exposures and events give Flagsmith the same result.
import { createHash } from 'node:crypto';

const SIM = {
  preferredSlotShare: { '11-13': 0.1, '13-15': 0.08, '15-17': 0.07, '17-19': 0.25, '19-21': 0.35, '21-23': 0.15 },
  flexibleShare: 0.35,
  slotDistancePenalty: { flexible: 0.5, fixed: 2.5 },
  priceSensitivityPerRupee: { min: 0.02, max: 0.12 },
  riderSignalBonus: 0.25,
  baseOrderRate: 0.78,
  orderRateChangePerRupee: -0.004,
};

const BASKET_SUBTOTAL = 68 + 245 + 84 + 60 + 42 + 51; // ₹550
const COST_MODEL = { productMarginRate: 0.16, riderBaseCost: 30, surgeThreshold: 60, surgePerPoint: 1.2, peakThreshold: 70, ridersOnShift: 20 };
const SLOTS = [
  { id: '11-13', load: 50 },
  { id: '13-15', load: 35 },
  { id: '15-17', load: 30 },
  { id: '17-19', load: 80 },
  { id: '19-21', load: 100 },
  { id: '21-23', load: 75 },
];
const CONTROL = 'flat';
const TREATMENT = 'load_priced';
const FEES = { [CONTROL]: { offpeak: 30, peak: 30 }, [TREATMENT]: { offpeak: 15, peak: 40 } };

const isPeak = (slot) => slot.load >= COST_MODEL.peakThreshold;
const deliveryFee = (variant, slot) => FEES[variant === TREATMENT ? TREATMENT : CONTROL][isPeak(slot) ? 'peak' : 'offpeak'];
const riderCost = (slot) => COST_MODEL.riderBaseCost + COST_MODEL.surgePerPoint * Math.max(0, slot.load - COST_MODEL.surgeThreshold);
const ridersFree = (slot) => Math.max(0, Math.round(COST_MODEL.ridersOnShift * (1 - slot.load / 100)));
const contribution = (variant, slot) =>
  Math.round(Math.round(BASKET_SUBTOTAL * COST_MODEL.productMarginRate) + deliveryFee(variant, slot) - riderCost(slot));

function rngFor(identifier) {
  let a = createHash('sha256').update(identifier).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gumbel = (rng) => -Math.log(-Math.log(Math.max(rng(), 1e-12)));

function makeShopper(rng) {
  let r = rng();
  let preferred = SLOTS.length - 1;
  for (let i = 0; i < SLOTS.length; i++) {
    r -= SIM.preferredSlotShare[SLOTS[i].id] ?? 0;
    if (r <= 0) {
      preferred = i;
      break;
    }
  }
  const flexible = rng() < SIM.flexibleShare;
  const { min, max } = SIM.priceSensitivityPerRupee;
  return { preferred, flexible, sensitivity: min + rng() * (max - min) };
}

function chooseSlot(shopper, variant, rng) {
  const penalty = shopper.flexible ? SIM.slotDistancePenalty.flexible : SIM.slotDistancePenalty.fixed;
  let best = null;
  SLOTS.forEach((slot, i) => {
    let u = -penalty * Math.abs(i - shopper.preferred) - shopper.sensitivity * deliveryFee(variant, slot);
    if (variant === TREATMENT && !isPeak(slot)) u += SIM.riderSignalBonus;
    u += gumbel(rng);
    if (!best || u > best.u) best = { slot, u };
  });
  return best.slot;
}

function placesOrder(variant, slot, rng) {
  const delta = deliveryFee(variant, slot) - deliveryFee(CONTROL, slot);
  const p = Math.min(1, Math.max(0, SIM.baseOrderRate + SIM.orderRateChangePerRupee * delta));
  return rng() < p;
}

const slotChanges = SLOTS.map((slot, i) => {
  const peak = isPeak(slot);
  return {
    selector: `.slots .slot:nth-child(${i + 1}) .slot-fee`,
    text: `₹${FEES[TREATMENT][peak ? 'peak' : 'offpeak']}`,
    position: 'afterend',
    insertHtml: peak ? '<span class="chip busy">Riders busy</span>' : `<span class="chip free">${ridersFree(slot)} riders free</span>`,
  };
});

export default {
  id: 'slotwise',
  title: 'Slotwise: can load-based delivery pricing move orders off peak?',
  environment: 'Slotwise simulation',
  flag: 'web_slot_pricing',
  // The hand-coded version, as Slotwise built it: a plain multivariate flag read with the SDK.
  sdk: { flag: 'sdk_slot_pricing', control: 'flat', variation: { key: 'load_priced', value: 'load_priced' } },
  visitors: 820,
  seed: 0,
  noCode: false,
  control: { pages: ['/'], trigger: '.slots', changes: [] },
  variations: [{ key: 'load_priced', value: { pages: ['/'], trigger: '.slots', changes: slotChanges } }],
  experiment: {
    name: 'Load-priced delivery slots',
    hypothesis:
      'Pricing delivery by rider load (₹15 off-peak, ₹40 peak, riders free shown) instead of a flat ₹30 gets more shoppers to book off-peak, without fewer orders.',
  },
  metrics: [
    { role: 'primary', name: 'Off-peak slot chosen', event: 'offpeak_slot_chosen', aggregation: 'occurrence', direction: 'up', expected: 'increase' },
    { role: 'secondary', name: 'Contribution per shopper (₹, estimate)', event: 'order_placed', aggregation: 'mean', direction: 'up', expected: 'increase' },
    { role: 'guardrail', name: 'Order placed', event: 'order_placed', aggregation: 'occurrence', direction: 'up', expected: 'not_decrease' },
  ],

  /** One simulated shopper (same person id = same shopper in both pipelines), given their variant. */
  visit({ person, variant }) {
    const v = variant === TREATMENT ? TREATMENT : CONTROL;
    const rng = rngFor(person);
    const shopper = makeShopper(rng);
    const slot = chooseSlot(shopper, v, rng);
    const ordered = placesOrder(v, slot, rng);
    const events = [];
    if (ordered) {
      events.push({ event: 'order_placed', value: contribution(v, slot) });
      if (!isPeak(slot)) events.push({ event: 'offpeak_slot_chosen' });
    }
    return { exposed: true, events, outcome: ordered ? (isPeak(slot) ? 'peak order' : 'off-peak order') : 'no order' };
  },
};
