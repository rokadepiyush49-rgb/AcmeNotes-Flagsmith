'use strict';
// Unit tests for the DOM-free parts of fs-web-experiments.js (node --test).
const test = require('node:test');
const assert = require('node:assert/strict');
const fswe = require('../src/fs-web-experiments.js');

const loc = (href) => {
  const u = new URL(href);
  return { href: u.href, origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash, hostname: u.hostname };
};

// Shape of a real GET /api/v1/identities/ response from self-hosted Flagsmith with an experiment running.
const FLAGS = [
  {
    feature: { id: 1, name: 'web_hero_test', type: 'MULTIVARIATE' },
    enabled: true,
    feature_state_value: '{"pages":["/","/index.html"],"changes":[{"selector":"#hero-title","text":"Hi"}]}',
    variant: 'bold_headline',
    metadata: { experiment: { id: 1, name: 'Homepage hero headline', in_experiment: true } },
  },
  {
    feature: { id: 2, name: 'web_goals', type: 'STANDARD' },
    enabled: true,
    feature_state_value: '[{"event":"signup_click","click":"[data-cta=\\"signup\\"]"},{"event":"done","page":"/thanks.html"},{"event":"$bad","click":"a"}]',
    variant: null,
  },
  { feature: { id: 3, name: 'web_off', type: 'STANDARD' }, enabled: false, feature_state_value: '{"changes":[]}' },
  { feature: { id: 4, name: 'checkout_v2', type: 'STANDARD' }, enabled: true, feature_state_value: null },
];
const CFG = { prefix: 'web_', goalsFlag: 'web_goals' };

test('normalizeApi adds a trailing slash and defaults to Flagsmith Edge', () => {
  assert.equal(fswe.normalizeApi('http://localhost:8000/api/v1'), 'http://localhost:8000/api/v1/');
  assert.equal(fswe.normalizeApi('http://localhost:8000/api/v1/'), 'http://localhost:8000/api/v1/');
  assert.equal(fswe.normalizeApi(''), 'https://edge.api.flagsmith.com/api/v1/');
});

test('eventsUrlFor: self-hosted API, Flagsmith Cloud, explicit override', () => {
  assert.equal(fswe.eventsUrlFor('http://localhost:8000/api/v1/'), 'http://localhost:8000/api/v1/events');
  assert.equal(fswe.eventsUrlFor('https://edge.api.flagsmith.com/api/v1/'), 'https://events.api.flagsmith.com/v1/events');
  assert.equal(fswe.eventsUrlFor('http://x/api/v1/', 'https://ingest.example.com/v1/events'), 'https://ingest.example.com/v1/events');
});

test('parseVariant handles objects, array shorthand, empty and invalid values', () => {
  const v = fswe.parseVariant('{"pages":"/pricing","changes":[{"selector":"h1","text":"x"},{"text":"no selector"}],"redirect":"/b"}');
  assert.deepEqual(v, { pages: ['/pricing'], changes: [{ selector: 'h1', text: 'x' }], css: '', redirect: '/b', trigger: '' });
  assert.equal(fswe.parseVariant('{"trigger":".screen.quote"}').trigger, '.screen.quote');
  assert.deepEqual(fswe.parseVariant('[{"selector":"h1","hide":true}]').changes, [{ selector: 'h1', hide: true }]);
  assert.equal(fswe.parseVariant(''), null);
  assert.equal(fswe.parseVariant(null), null);
  assert.ok(fswe.parseVariant('{not json').error);
  assert.ok(fswe.parseVariant('true').error);
});

test('matchesPage: exact, trailing slash, index.html, wildcards, full URLs', () => {
  const home = loc('https://acme.test/');
  const index = loc('https://acme.test/index.html?utm_source=x');
  const pricing = loc('https://acme.test/pricing/');
  const post = loc('https://acme.test/blog/2026/launch');
  assert.ok(fswe.matchesPage([], post));
  assert.ok(fswe.matchesPage(['/'], index));
  assert.ok(fswe.matchesPage('/index.html', home));
  assert.ok(fswe.matchesPage(['/pricing'], pricing));
  assert.ok(fswe.matchesPage(['/blog/*'], post));
  assert.ok(fswe.matchesPage(['*'], post));
  assert.ok(fswe.matchesPage(['https://acme.test/blog/*'], post));
  assert.ok(!fswe.matchesPage(['https://other.test/blog/*'], post));
  assert.ok(!fswe.matchesPage(['/pricing'], home));
  assert.ok(!fswe.matchesPage(['/pricing'], loc('https://acme.test/pricing-b.html')));
});

test('readFlags keeps enabled web_* flags with their variant and experiment', () => {
  const flags = fswe.readFlags(FLAGS, CFG);
  assert.equal(flags.length, 1);
  assert.equal(flags[0].name, 'web_hero_test');
  assert.equal(flags[0].variant, 'bold_headline');
  assert.equal(flags[0].inExperiment, true);
  assert.equal(flags[0].experimentId, 1);
  assert.equal(flags[0].config.changes[0].text, 'Hi');
});

test('readGoals reads the goals flag and drops reserved event names', () => {
  assert.deepEqual(fswe.readGoals(FLAGS, CFG), [
    { event: 'signup_click', click: '[data-cta="signup"]' },
    { event: 'done', page: '/thanks.html' },
  ]);
  assert.deepEqual(fswe.readGoals([], CFG), []);
});

test('buildExposure matches the event format the Flagsmith API validates', () => {
  const [flag] = fswe.readFlags(FLAGS, CFG);
  const e = fswe.buildExposure(flag, 'anon_1', '/', 1_800_000_000_000);
  assert.equal(e.event, '$flag_exposure');
  assert.equal(e.feature_name, 'web_hero_test');
  assert.equal(e.identifier, 'anon_1');
  assert.equal(e.value, 'bold_headline'); // the variant key, as a string
  assert.equal(e.timestamp, 1_800_000_000_000);
  assert.equal(e.metadata.experiment_id, 1);
  assert.match(e.metadata.event_id, /^[0-9a-f-]{36}$/);
});

test('buildEvent stringifies numeric values and leaves empty ones null', () => {
  assert.equal(fswe.buildEvent('purchase', 'u', { value: 49.5 }).value, '49.5');
  assert.equal(fswe.buildEvent('signup', 'u', { value: '' }).value, null);
  assert.equal(fswe.buildEvent('signup', 'u').feature_name, null);
});

test('redirectTarget keeps UTMs and hash, and never loops or runs javascript:', () => {
  const from = loc('https://acme.test/pricing.html?utm_source=ads#faq');
  assert.equal(fswe.redirectTarget('/pricing-b.html', from), 'https://acme.test/pricing-b.html?utm_source=ads#faq');
  assert.equal(fswe.redirectTarget('/pricing-b.html?utm_source=keep', from), 'https://acme.test/pricing-b.html?utm_source=keep#faq');
  assert.equal(fswe.redirectTarget('/pricing.html', from), null);
  assert.equal(fswe.redirectTarget('javascript:alert(1)', from), null);
});

test('collectTraits picks up UTMs, device, language and external referrer', () => {
  const traits = fswe.collectTraits(
    loc('https://acme.test/?utm_campaign=launch&utm_source=newsletter'),
    { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile', language: 'en-GB' },
    'https://news.example.com/post'
  );
  assert.deepEqual(traits, {
    utm_source: 'newsletter',
    utm_campaign: 'launch',
    device: 'mobile',
    language: 'en-gb',
    referrer: 'news.example.com',
  });
  assert.equal(fswe.collectTraits(loc('https://acme.test/'), {}, 'https://acme.test/x').referrer, undefined);
});

test('changedTraits only returns traits that changed', () => {
  assert.deepEqual(fswe.changedTraits({ device: 'desktop', utm_source: 'ads' }, '{"device":"desktop"}'), { utm_source: 'ads' });
  assert.equal(fswe.changedTraits({ device: 'desktop' }, '{"device":"desktop"}'), null);
  assert.deepEqual(fswe.changedTraits({ device: 'mobile' }, null), { device: 'mobile' });
});

test('compactFlags keeps only web_* flags and the fields the script reads', () => {
  const compact = fswe.compactFlags(FLAGS, CFG);
  assert.deepEqual(compact.map((f) => f.feature.name), ['web_hero_test', 'web_goals', 'web_off']);
  assert.deepEqual(Object.keys(compact[0]).sort(), ['enabled', 'feature', 'feature_state_value', 'metadata', 'variant']);
  // A compacted cache still reads back to the same flags and goals.
  assert.deepEqual(fswe.readFlags(compact, CFG), fswe.readFlags(FLAGS, CFG));
  assert.deepEqual(fswe.readGoals(compact, CFG), fswe.readGoals(FLAGS, CFG));
});

test('readCache: same environment and identity, not too old', () => {
  const raw = JSON.stringify({ key: 'env|anon_1', at: 1_000_000, flags: [] });
  assert.ok(fswe.readCache(raw, 'env|anon_1', 1_000_000 + 5_000, 60_000));
  assert.equal(fswe.readCache(raw, 'env|anon_2', 1_000_000 + 5_000, 60_000), null); // other visitor
  assert.equal(fswe.readCache(raw, 'env|anon_1', 1_000_000 + 90_000, 60_000), null); // expired
  assert.equal(fswe.readCache('not json', 'env|anon_1', 1_000_000, 60_000), null);
  assert.equal(fswe.readCache(null, 'env|anon_1', 1_000_000, 60_000), null);
});

test('readConfig: data attributes win over window.fsweConfig; editor sits next to the script', () => {
  const script = {
    src: 'https://cdn.example.com/fswe/fs-web-experiments.js?v=1',
    dataset: { environmentKey: 'from-tag', timeout: '800' },
  };
  const cfg = fswe.readConfig(script, { environmentKey: 'from-global', api: 'http://localhost:8000/api/v1', debug: true });
  assert.equal(cfg.environmentKey, 'from-tag');
  assert.equal(cfg.api, 'http://localhost:8000/api/v1/');
  assert.equal(cfg.eventsUrl, 'http://localhost:8000/api/v1/events');
  assert.equal(cfg.timeout, 800);
  assert.equal(cfg.debug, true);
  assert.equal(cfg.editorSrc, 'https://cdn.example.com/fswe/fs-editor.js');
  assert.equal(fswe.readConfig(null, {}).prefix, 'web_');
});
