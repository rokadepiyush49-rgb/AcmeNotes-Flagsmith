/*!
 * Flagsmith Web Experiments v0.1.0
 * No-code A/B tests, split-URL tests and personalization for any website,
 * built on self-hosted Flagsmith and its native Experimentation.
 * MIT License.
 *
 * Usage (in <head>, before your styles, without async/defer):
 *   <script src="https://your-cdn/fs-web-experiments.js"
 *           data-api="https://flagsmith.example.com/api/v1/"
 *           data-environment-key="YOUR_CLIENT_SIDE_ENVIRONMENT_KEY"></script>
 */
(function (global, factory) {
  'use strict';
  var lib = factory(global);
  if (typeof module === 'object' && module.exports) {
    module.exports = lib; // Node: expose the pure helpers for unit tests.
  } else if (global.document) {
    lib.boot(global.document.currentScript);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (window) {
  'use strict';

  const VERSION = '0.1.0';
  const EXPOSURE_EVENT = '$flag_exposure';
  const CLOUD_API_HOST = 'edge.api.flagsmith.com';
  const CLOUD_EVENTS_URL = 'https://events.api.flagsmith.com/v1/events';
  const KEYS = {
    id: 'fswe_id',
    traits: 'fswe_traits',
    exposed: 'fswe_exposed',
    outbox: 'fswe_outbox',
    edit: 'fswe_edit',
    qaIdentity: 'fswe_qa_identity',
  };
  const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  const MAX_EVENT_AGE_MS = 9 * 24 * 60 * 60 * 1000; // Flagsmith rejects events older than 10 days.
  const MAX_OUTBOX = 500;
  const BATCH_SIZE = 50;
  const LEASE_MS = 15000; // a send in progress owns its events for this long
  const INSERT_POSITIONS = ['beforebegin', 'afterbegin', 'beforeend', 'afterend'];

  // ---------------------------------------------------------------------------
  // Pure helpers (no DOM). Exported for the Node unit tests.
  // ---------------------------------------------------------------------------

  function normalizeApi(url) {
    const value = String(url || '').trim();
    if (!value) return 'https://' + CLOUD_API_HOST + '/api/v1/';
    return value.endsWith('/') ? value : value + '/';
  }

  /** Self-hosted "Flagsmith database" mode receives events on the API itself. */
  function eventsUrlFor(api, override) {
    if (override) return String(override);
    try {
      if (new URL(api).hostname === CLOUD_API_HOST) return CLOUD_EVENTS_URL;
    } catch (e) {
      /* fall through */
    }
    return api + 'events';
  }

  function toList(value) {
    if (value == null || value === '') return [];
    return (Array.isArray(value) ? value : [value]).map(String).filter(Boolean);
  }

  function parseJson(text) {
    if (typeof text !== 'string') return text;
    try {
      return JSON.parse(text);
    } catch (e) {
      return undefined;
    }
  }

  /**
   * A variation's value is JSON:
   *   { "pages": ["/pricing"], "changes": [...], "css": "...", "redirect": "/pricing-b" }
   * A bare array is shorthand for { "changes": [...] }.
   * Returns null for an empty value and { error } for an invalid one.
   */
  function parseVariant(raw) {
    if (raw == null || raw === '') return null;
    let value = raw;
    if (typeof raw === 'string') {
      value = parseJson(raw);
      if (value === undefined) return { error: 'value is not valid JSON' };
    }
    if (Array.isArray(value)) value = { changes: value };
    if (!value || typeof value !== 'object') return { error: 'value must be a JSON object' };
    return {
      pages: toList(value.pages),
      changes: Array.isArray(value.changes)
        ? value.changes.filter((c) => c && typeof c === 'object' && typeof c.selector === 'string')
        : [],
      css: typeof value.css === 'string' ? value.css : '',
      redirect: typeof value.redirect === 'string' ? value.redirect : '',
      // Record the exposure only once this element is on the page (e.g. a quote or
      // modal that appears later), not on page load. Use the same trigger in every
      // variation, including control.
      trigger: typeof value.trigger === 'string' ? value.trigger : '',
    };
  }

  /** "/pricing/" and "/pricing" are the same page, and so are "/" and "/index.html". */
  function normalizePath(path) {
    let p = String(path || '/').replace(/\/index\.html?$/i, '/');
    if (!p.startsWith('/')) p = '/' + p;
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return p;
  }

  function globToRegExp(glob) {
    const source = glob
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp('^' + source + '$');
  }

  /**
   * Page patterns: "/pricing", "/blog/*", "*", or a full URL such as
   * "https://shop.example.com/products/*". Query strings and hashes are ignored.
   * No patterns means every page.
   */
  function matchesPage(patterns, loc) {
    const list = toList(patterns);
    if (!list.length) return true;
    const path = normalizePath(loc.pathname);
    return list.some((pattern) => {
      const full = pattern.match(/^([a-z][a-z0-9+.-]*:\/\/[^/]+)(\/.*)?$/i);
      if (full) {
        const origin = full[1].toLowerCase();
        return globToRegExp(origin + normalizePath(full[2] || '/')).test(loc.origin.toLowerCase() + path);
      }
      if (pattern === '*') return true;
      return globToRegExp(normalizePath(pattern)).test(path);
    });
  }

  /** Pick the enabled web_* flags out of a Flagsmith identities response. */
  function readFlags(flags, cfg) {
    const out = [];
    (flags || []).forEach((flag) => {
      const name = flag && flag.feature && flag.feature.name;
      if (typeof name !== 'string' || !name.startsWith(cfg.prefix) || name === cfg.goalsFlag) return;
      if (!flag.enabled) return;
      const experiment = flag.metadata && flag.metadata.experiment;
      out.push({
        name,
        variant: flag.variant == null ? null : String(flag.variant),
        inExperiment: !!(experiment && experiment.in_experiment),
        experimentId: experiment ? experiment.id : null,
        config: parseVariant(flag.feature_state_value),
      });
    });
    return out;
  }

  /** Goals flag value: [{ "event": "signup", "click": ".cta" }, { "event": "paid", "page": "/thanks" }] */
  function readGoals(flags, cfg) {
    const flag = (flags || []).find((f) => f && f.feature && f.feature.name === cfg.goalsFlag);
    if (!flag || !flag.enabled) return [];
    let value = parseJson(flag.feature_state_value);
    if (value && !Array.isArray(value) && Array.isArray(value.goals)) value = value.goals;
    if (!Array.isArray(value)) return [];
    return value.filter(
      (g) => g && typeof g.event === 'string' && g.event && !g.event.startsWith('$') && (g.click || g.page)
    );
  }

  function collectTraits(loc, nav, referrer) {
    const traits = {};
    const params = new URLSearchParams(loc.search || '');
    UTM_KEYS.forEach((key) => {
      const value = params.get(key);
      if (value) traits[key] = value.slice(0, 200);
    });
    const ua = (nav && nav.userAgent) || '';
    traits.device = /Mobi|Android|iPhone|iPad|iPod/i.test(ua) ? 'mobile' : 'desktop';
    if (nav && nav.language) traits.language = String(nav.language).toLowerCase();
    if (referrer) {
      try {
        const host = new URL(referrer).hostname;
        if (host && host !== loc.hostname) traits.referrer = host;
      } catch (e) {
        /* ignore */
      }
    }
    return traits;
  }

  /** Only send traits that changed since the last successful send. */
  function changedTraits(current, previousJson) {
    const previous = parseJson(previousJson) || {};
    const changed = {};
    Object.keys(current).forEach((key) => {
      const value = current[key];
      if (value == null || value === '') return;
      if (previous[key] !== value) changed[key] = value;
    });
    return Object.keys(changed).length ? changed : null;
  }

  /** Split-URL target, keeping the visitor's query string (UTMs) and hash. Null = stay. */
  function redirectTarget(redirect, loc) {
    let target;
    try {
      target = new URL(redirect, loc.href);
    } catch (e) {
      return null;
    }
    if (!/^https?:$/.test(target.protocol)) return null;
    new URLSearchParams(loc.search || '').forEach((value, key) => {
      if (!target.searchParams.has(key)) target.searchParams.set(key, value);
    });
    if (!target.hash && loc.hash) target.hash = loc.hash;
    if (target.origin === loc.origin && normalizePath(target.pathname) === normalizePath(loc.pathname)) {
      return null;
    }
    return target.href;
  }

  function uuid() {
    const c = window.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    const b = new Uint8Array(16);
    if (c && c.getRandomValues) c.getRandomValues(b);
    else for (let i = 0; i < 16; i++) b[i] = (Math.random() * 256) | 0;
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  /** The wire format Flagsmith's SDKs use for POST /api/v1/events. */
  function buildEvent(name, identifier, opts, now) {
    const o = opts || {};
    return {
      event: String(name),
      feature_name: o.featureName || null,
      identifier,
      timestamp: now || Date.now(),
      value: o.value == null || o.value === '' ? null : String(o.value),
      metadata: Object.assign(
        { event_id: uuid(), source: 'fs-web-experiments', script_version: VERSION },
        o.page ? { page: o.page } : {},
        o.metadata || {}
      ),
    };
  }

  /** Exposure value must be the variant key ("control" or the variation's key). */
  function buildExposure(flag, identifier, page, now) {
    return buildEvent(
      EXPOSURE_EVENT,
      identifier,
      { featureName: flag.name, value: flag.variant, page, metadata: { experiment_id: flag.experimentId } },
      now
    );
  }

  function readConfig(script, globalCfg) {
    const data = (script && script.dataset) || {};
    const g = globalCfg || {};
    const pick = (key) => (data[key] !== undefined ? data[key] : g[key]);
    const api = normalizeApi(pick('api'));
    const timeout = parseInt(pick('timeout'), 10);
    const base = script && script.src ? script.src.replace(/[^/]*([?#].*)?$/, '') : '';
    return {
      api,
      environmentKey: String(pick('environmentKey') || ''),
      eventsUrl: eventsUrlFor(api, pick('eventsUrl')),
      prefix: String(pick('prefix') || 'web_'),
      goalsFlag: String(pick('goalsFlag') || 'web_goals'),
      timeout: Number.isFinite(timeout) && timeout >= 0 ? timeout : 1500,
      antiFlicker: String(pick('antiFlicker')) !== 'false',
      collectTraits: String(pick('collectTraits')) !== 'false',
      identity: pick('identity') ? String(pick('identity')) : null,
      traits: g.traits && typeof g.traits === 'object' ? g.traits : {},
      debug: String(pick('debug')) === 'true',
      editorSrc: String(pick('editorSrc') || (base ? base + 'fs-editor.js' : '')),
    };
  }

  // ---------------------------------------------------------------------------
  // DOM: applying a variation's changes
  // ---------------------------------------------------------------------------

  function splitClasses(value) {
    return String(value).split(/\s+/).filter(Boolean);
  }

  function cssProperty(key) {
    return key.includes('-') ? key : key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  }

  /**
   * One change: { selector, text?, html?, attr?, style?, hide?, addClass?, removeClass?,
   * insertHtml?, position? }. Idempotent, so it can be re-applied whenever the DOM changes.
   */
  function applyToElement(el, change, key) {
    const memo = el.__fswe || (el.__fswe = {});
    if (typeof change.text === 'string' && el.textContent !== change.text) {
      el.textContent = change.text;
    }
    if (typeof change.html === 'string' && memo['html:' + key] !== el.innerHTML) {
      el.innerHTML = change.html;
      memo['html:' + key] = el.innerHTML; // the browser's normalised form
    }
    if (change.attr && typeof change.attr === 'object') {
      Object.keys(change.attr).forEach((name) => {
        const value = change.attr[name];
        if (value === null || value === false) {
          if (el.hasAttribute(name)) el.removeAttribute(name);
        } else if (el.getAttribute(name) !== String(value)) {
          el.setAttribute(name, String(value));
        }
      });
    }
    if (change.style && typeof change.style === 'object') {
      Object.keys(change.style).forEach((name) => {
        const prop = cssProperty(name);
        const memoKey = 'style:' + prop;
        if (memo[memoKey] !== undefined && el.style.getPropertyValue(prop) === memo[memoKey]) return;
        el.style.setProperty(prop, String(change.style[name]), 'important');
        memo[memoKey] = el.style.getPropertyValue(prop);
      });
    }
    if (change.hide === true && el.style.getPropertyValue('display') !== 'none') {
      el.style.setProperty('display', 'none', 'important');
    }
    if (change.addClass) {
      splitClasses(change.addClass).forEach((c) => el.classList.contains(c) || el.classList.add(c));
    }
    if (change.removeClass) {
      splitClasses(change.removeClass).forEach((c) => el.classList.contains(c) && el.classList.remove(c));
    }
    if (typeof change.insertHtml === 'string' && !memo['insert:' + key]) {
      const position = INSERT_POSITIONS.includes(change.position) ? change.position : 'afterend';
      el.insertAdjacentHTML(position, change.insertHtml);
      memo['insert:' + key] = true;
    }
  }

  /** items: [{ flag, changes, css }]. Returns how many elements were touched. */
  function applyChanges(doc, items, warn) {
    let touched = 0;
    items.forEach((item) => {
      if (item.css) {
        const id = 'fswe-css-' + item.flag.replace(/[^\w-]/g, '_');
        let style = doc.getElementById(id);
        if (!style) {
          style = doc.createElement('style');
          style.id = id;
          (doc.head || doc.documentElement).appendChild(style);
        }
        if (style.textContent !== item.css) style.textContent = item.css;
      }
      item.changes.forEach((change, index) => {
        let elements;
        try {
          elements = doc.querySelectorAll(change.selector);
        } catch (e) {
          if (warn) warn(item.flag + ': invalid selector "' + change.selector + '"');
          return;
        }
        elements.forEach((el) => {
          applyToElement(el, change, item.flag + ':' + index);
          touched++;
        });
      });
    });
    return touched;
  }

  // ---------------------------------------------------------------------------
  // Browser runtime
  // ---------------------------------------------------------------------------

  function makeStorage(win, name) {
    let store = null;
    try {
      store = win[name];
      store.setItem('__fswe', '1');
      store.removeItem('__fswe');
    } catch (e) {
      store = null;
    }
    const memory = {};
    return {
      get(key) {
        try {
          return store ? store.getItem(key) : key in memory ? memory[key] : null;
        } catch (e) {
          return null;
        }
      },
      set(key, value) {
        try {
          if (store) store.setItem(key, value);
          else memory[key] = value;
        } catch (e) {
          /* quota or privacy mode */
        }
      },
      remove(key) {
        try {
          if (store) store.removeItem(key);
          else delete memory[key];
        } catch (e) {
          /* ignore */
        }
      },
    };
  }

  function readCookie(doc, name) {
    const match = ('; ' + doc.cookie).split('; ' + name + '=');
    return match.length > 1 ? decodeURIComponent(match.pop().split(';')[0]) : null;
  }

  function writeCookie(doc, name, value) {
    try {
      doc.cookie =
        name + '=' + encodeURIComponent(value) + '; path=/; max-age=' + 400 * 24 * 3600 + '; SameSite=Lax';
    } catch (e) {
      /* ignore */
    }
  }

  function whenDomReady(doc) {
    if (doc.readyState !== 'loading') return Promise.resolve();
    return new Promise((resolve) => doc.addEventListener('DOMContentLoaded', resolve, { once: true }));
  }

  function hidePage(doc, timeout) {
    const style = doc.createElement('style');
    style.id = 'fswe-anti-flicker';
    style.textContent = 'html{opacity:0 !important}';
    (doc.head || doc.documentElement).appendChild(style);
    let shown = false;
    const show = () => {
      if (shown) return;
      shown = true;
      style.remove();
    };
    setTimeout(show, timeout);
    return show;
  }

  function createOutbox(win, local, cfg, log) {
    let timer = null;
    let sending = false;
    let disabled = false;

    const read = () => {
      const list = parseJson(local.get(KEYS.outbox));
      return Array.isArray(list) ? list : [];
    };
    const write = (list) => local.set(KEYS.outbox, JSON.stringify(list.slice(-MAX_OUTBOX)));
    const idOf = (e) => e && e.metadata && e.metadata.event_id;

    function schedule(ms) {
      if (timer || disabled) return;
      timer = setTimeout(() => {
        timer = null;
        flush(false);
      }, ms);
    }

    function remove(ids) {
      write(read().filter((e) => !ids.has(idOf(e))));
    }

    // Once the page is going away, the browser still delivers keepalive requests but this
    // page sees them fail. Re-queuing them then would send them twice from the next page.
    let unloading = false;
    win.addEventListener('pagehide', () => (unloading = true), true);
    win.addEventListener('pageshow', () => (unloading = false), true);

    function release(ids, batch) {
      // Put events back for a retry: unlease them, or re-add them if they were handed off.
      if (unloading) return;
      const list = read();
      const present = new Set(list.map(idOf));
      list.forEach((e) => ids.has(idOf(e)) && delete e._lease);
      batch.forEach((e) => present.has(idOf(e)) || list.push(e));
      write(list);
    }

    /**
     * Events live in localStorage until delivered, so a click that navigates away is
     * not lost and is retried from the next page. A normal send leases its events, so
     * another tab or the next page won't send them twice. A send while the page is
     * unloading (keepalive) hands the events to the browser and removes them at once,
     * because this page will never see the response.
     */
    function flush(keepalive) {
      if (sending || disabled) return Promise.resolve();
      const now = Date.now();
      const cutoff = now - MAX_EVENT_AGE_MS;
      const list = read().filter((e) => e && e.timestamp > cutoff);
      const batch = list.filter((e) => !e._lease || now - e._lease > LEASE_MS).slice(0, BATCH_SIZE);
      if (!batch.length) {
        write(list);
        return Promise.resolve();
      }
      const ids = new Set(batch.map(idOf));
      if (keepalive) write(list.filter((e) => !ids.has(idOf(e))));
      else write(list.map((e) => (ids.has(idOf(e)) ? Object.assign(e, { _lease: now }) : e)));
      const payload = batch.map((e) => {
        const copy = Object.assign({}, e);
        delete copy._lease;
        return copy;
      });
      sending = true;
      return win
        .fetch(cfg.eventsUrl, {
          method: 'POST',
          keepalive: !!keepalive,
          headers: { 'Content-Type': 'application/json', 'X-Environment-Key': cfg.environmentKey },
          body: JSON.stringify({ events: payload }),
        })
        .then(
          (res) => {
            if (res.ok || res.status === 400 || res.status === 413) {
              remove(ids); // accepted, or rejected as invalid: never retry those
              if (!res.ok) res.text().then((t) => log('events rejected', res.status, t));
              else log('sent', payload.length, 'event(s)');
            } else if (res.status === 401 || res.status === 403 || res.status === 404) {
              disabled = true;
              release(ids, payload);
              console.warn(
                '[fs-web-experiments] Flagsmith is not accepting events (' +
                  res.status +
                  '). Enable a warehouse for this environment (Environment settings > Warehouse).'
              );
            } else {
              release(ids, payload);
              schedule(5000);
            }
          },
          () => {
            // A keepalive send that "fails" here was usually cut off by navigation,
            // and the browser delivers it anyway: don't retry it.
            if (!keepalive) release(ids, payload);
            schedule(5000);
          }
        )
        .finally(() => {
          sending = false;
          if (read().some((e) => !e._lease)) schedule(1000);
        });
    }

    function add(event, urgent) {
      const list = read();
      list.push(event);
      write(list);
      if (urgent) flush(true);
      else schedule(1000);
    }

    return { add, flush, size: () => read().length };
  }

  function boot(script) {
    if (window.fswe && window.fswe.version) return window.fswe; // loaded twice
    const doc = window.document;
    const loc = window.location;
    const params = new URLSearchParams(loc.search);
    const cfg = readConfig(script, window.fsweConfig);
    if (params.get('fs_debug') === '1') cfg.debug = true;
    const local = makeStorage(window, 'localStorage');
    const session = makeStorage(window, 'sessionStorage');
    const log = (...args) => cfg.debug && console.log('[fs-web-experiments]', ...args);
    const warned = new Set();
    const warn = (msg) => {
      if (warned.has(msg)) return;
      warned.add(msg);
      console.warn('[fs-web-experiments] ' + msg);
    };

    // Visual editor mode: ?fs_edit=1 (sticks for the tab until ?fs_edit=0).
    if (params.get('fs_edit') === '1') session.set(KEYS.edit, '1');
    if (params.get('fs_edit') === '0') session.remove(KEYS.edit);
    const editing = session.get(KEYS.edit) === '1';

    // Identity: ?fs_identity= (QA: sticks for this tab only, "?fs_identity=" clears it)
    // > data-identity > this browser's saved anonymous id.
    if (params.has('fs_identity')) {
      if (params.get('fs_identity')) session.set(KEYS.qaIdentity, params.get('fs_identity'));
      else session.remove(KEYS.qaIdentity);
    }
    let identity = session.get(KEYS.qaIdentity) || cfg.identity;
    if (!identity) {
      identity = local.get(KEYS.id) || readCookie(doc, KEYS.id);
      if (!identity) identity = 'anon_' + uuid();
      local.set(KEYS.id, identity);
      writeCookie(doc, KEYS.id, identity);
    }

    const outbox = createOutbox(window, local, cfg, log);
    const state = { flags: [], goals: [], active: [], path: null };
    let resolveReady;
    const api = {
      version: VERSION,
      identity,
      editing,
      config: cfg,
      variants: {},
      ready: new Promise((resolve) => (resolveReady = resolve)),
      track(event, opts) {
        const name = String(event || '');
        if (!name || name.startsWith('$')) return warn('track(): invalid event name "' + name + '"');
        const o = opts || {};
        outbox.add(buildEvent(name, identity, { value: o.value, metadata: o.metadata, page: loc.pathname }), !!o.urgent);
      },
      flush: () => outbox.flush(false),
      /** Apply a variation's JSON to this page without recording anything (used by the editor). */
      preview(value) {
        const parsed = parseVariant(value);
        if (!parsed || parsed.error) return { error: parsed ? parsed.error : 'empty value', touched: 0 };
        return { touched: applyChanges(doc, [{ flag: 'preview', changes: parsed.changes, css: parsed.css }], warn) };
      },
      /** Forget this browser's anonymous id, traits and exposures. */
      reset() {
        [KEYS.id, KEYS.traits, KEYS.exposed, KEYS.outbox].forEach((k) => local.remove(k));
        session.remove(KEYS.qaIdentity);
        writeCookie(doc, KEYS.id, '');
      },
    };
    window.fswe = api;

    if (editing) {
      log('editor mode: experiments are paused on this tab');
      resolveReady(api.variants);
      if (cfg.editorSrc) {
        const s = doc.createElement('script');
        s.src = cfg.editorSrc;
        (doc.head || doc.documentElement).appendChild(s);
      }
      return api;
    }

    if (!cfg.environmentKey) {
      warn('missing data-environment-key');
      resolveReady(api.variants);
      return api;
    }

    const showPage = cfg.antiFlicker ? hidePage(doc, cfg.timeout) : () => {};
    let redirecting = false;

    // Experiments whose exposure waits for an element to appear (variation "trigger").
    const pendingTriggers = new Map();
    function checkTriggers() {
      pendingTriggers.forEach((entry, name) => {
        let found = false;
        try {
          found = !!doc.querySelector(entry.selector);
        } catch (e) {
          warn(name + ': invalid trigger selector "' + entry.selector + '"');
          pendingTriggers.delete(name);
          return;
        }
        if (found) {
          pendingTriggers.delete(name);
          expose(entry.flag);
        }
      });
    }

    // Re-apply when the page changes underneath us (SPAs, lazy content).
    const observer = new window.MutationObserver(() => applyNow());
    function applyNow() {
      observer.disconnect();
      if (!state.active.length && !pendingTriggers.size) return;
      try {
        if (state.active.length) applyChanges(doc, state.active, warn);
        checkTriggers();
      } finally {
        if (state.active.length || pendingTriggers.size) {
          observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
        }
      }
    }

    function expose(flag) {
      const exposed = parseJson(local.get(KEYS.exposed)) || {};
      const mark = identity + '|' + flag.variant + '|' + flag.experimentId;
      if (exposed[flag.name] === mark) return; // Flagsmith counts an identity once anyway
      exposed[flag.name] = mark;
      local.set(KEYS.exposed, JSON.stringify(exposed));
      outbox.add(buildExposure(flag, identity, loc.pathname), false);
      log('exposure', flag.name, flag.variant);
    }

    /** Work out what applies to the current URL. Returns a redirect URL or null. */
    function evaluatePage() {
      state.path = loc.pathname;
      pendingTriggers.clear();
      const active = [];
      let redirect = null;
      state.flags.forEach((flag) => {
        const c = flag.config;
        if (!c) return;
        if (c.error) return warn(flag.name + ': ' + c.error);
        if (!matchesPage(c.pages, loc)) return;
        if (flag.inExperiment && flag.variant != null) {
          if (c.trigger && !c.redirect) pendingTriggers.set(flag.name, { flag, selector: c.trigger });
          else expose(flag);
        }
        if (c.redirect && !redirect) {
          redirect = redirectTarget(c.redirect, loc);
          if (redirect) return;
        }
        if (c.changes.length || c.css) active.push({ flag: flag.name, changes: c.changes, css: c.css });
      });
      state.active = active;
      state.goals.forEach((goal) => {
        if (goal.page && !goal.click && matchesPage(goal.page, loc)) api.track(goal.event, { value: goal.value });
      });
      return redirect;
    }

    function go(url) {
      redirecting = true;
      log('split-URL redirect to', url);
      const timeout = new Promise((resolve) => setTimeout(resolve, 800));
      Promise.race([outbox.flush(true), timeout]).then(() => loc.replace(url));
    }

    function onNavigate() {
      if (loc.pathname === state.path || redirecting) return;
      const redirect = evaluatePage();
      if (redirect) go(redirect);
      else applyNow();
    }

    // Traits for segment targeting (personalization) – only sent when they change.
    const traits = Object.assign(
      cfg.collectTraits ? collectTraits(loc, window.navigator, doc.referrer) : {},
      cfg.traits
    );
    // The cache of sent traits belongs to one identity; a new identity gets all of them.
    const sent = parseJson(local.get(KEYS.traits)) || {};
    const sentForIdentity = sent.identity === identity ? sent.traits || {} : {};
    const traitsToSend = changedTraits(traits, JSON.stringify(sentForIdentity));
    const headers = { 'X-Environment-Key': cfg.environmentKey, Accept: 'application/json' };
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const abortTimer = controller && setTimeout(() => controller.abort(), Math.max(cfg.timeout, 1000) + 4000);
    const request = traitsToSend
      ? window.fetch(cfg.api + 'identities/', {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
          body: JSON.stringify({
            identifier: identity,
            traits: Object.keys(traitsToSend).map((k) => ({ trait_key: k, trait_value: traitsToSend[k] })),
          }),
          signal: controller && controller.signal,
        })
      : window.fetch(cfg.api + 'identities/?identifier=' + encodeURIComponent(identity), {
          headers,
          signal: controller && controller.signal,
        });

    request
      .then((res) => {
        if (!res.ok) throw new Error('Flagsmith responded with HTTP ' + res.status);
        return res.json();
      })
      .then((body) => {
        if (traitsToSend) {
          const saved = Object.assign({}, sentForIdentity, traitsToSend);
          local.set(KEYS.traits, JSON.stringify({ identity, traits: saved }));
        }
        const flags = (body && body.flags) || [];
        state.flags = readFlags(flags, cfg);
        state.goals = readGoals(flags, cfg);
        state.flags.forEach((f) => {
          api.variants[f.name] = { variant: f.variant, inExperiment: f.inExperiment, experimentId: f.experimentId };
        });
        log('identity', identity, 'variants', api.variants);
        const redirect = evaluatePage();
        if (redirect) return go(redirect);
        applyNow(); // whatever is already parsed
        return whenDomReady(doc).then(applyNow);
      })
      .catch((err) => warn(err && err.message ? err.message : String(err)))
      .then(() => {
        if (abortTimer) clearTimeout(abortTimer);
        if (!redirecting) showPage();
        resolveReady(api.variants);
      });

    // Conversions: data-fs-goal="event" attributes and click goals from the goals flag.
    doc.addEventListener(
      'click',
      (e) => {
        const target = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement;
        if (!target || !target.closest) return;
        const tagged = target.closest('[data-fs-goal]');
        if (tagged) {
          api.track(tagged.getAttribute('data-fs-goal'), {
            value: tagged.getAttribute('data-fs-goal-value'),
            urgent: true,
          });
        }
        state.goals.forEach((goal) => {
          if (!goal.click || (goal.page && !matchesPage(goal.page, loc))) return;
          try {
            if (target.closest(goal.click)) api.track(goal.event, { value: goal.value, urgent: true });
          } catch (err) {
            warn('goal "' + goal.event + '": invalid selector "' + goal.click + '"');
          }
        });
      },
      true
    );

    // Single-page apps: re-evaluate on client-side navigation.
    ['pushState', 'replaceState'].forEach((method) => {
      const original = window.history[method];
      if (typeof original !== 'function') return;
      window.history[method] = function () {
        const result = original.apply(this, arguments);
        setTimeout(onNavigate, 0);
        return result;
      };
    });
    window.addEventListener('popstate', onNavigate);

    // Deliver queued events when the visitor leaves; anything left is retried on the next page.
    window.addEventListener('pagehide', () => outbox.flush(true));
    doc.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'hidden') outbox.flush(true);
    });
    if (outbox.size()) outbox.flush(false);

    return api;
  }

  return {
    VERSION,
    EXPOSURE_EVENT,
    normalizeApi,
    eventsUrlFor,
    parseVariant,
    normalizePath,
    matchesPage,
    readFlags,
    readGoals,
    collectTraits,
    changedTraits,
    redirectTarget,
    buildEvent,
    buildExposure,
    readConfig,
    applyChanges,
    boot,
  };
});
