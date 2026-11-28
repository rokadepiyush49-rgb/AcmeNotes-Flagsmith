/*!
 * Flagsmith Web Experiments – visual editor v0.1.0 (MIT License)
 *
 * Loaded by fs-web-experiments.js when a page is opened with ?fs_edit=1.
 * Click any element, change it, and copy the generated JSON into a variation
 * of a web_* flag in Flagsmith. Nothing is saved to Flagsmith from here, so no
 * admin key ever reaches the browser.
 */
(function () {
  'use strict';
  if (window.__fsweEditor) return;
  window.__fsweEditor = true;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

  function start() {
    const DRAFT_KEY = 'fswe_editor_draft';
    const doc = document;
    const fswe = window.fswe;

    // ---- draft state (kept in sessionStorage so a reload keeps your work) -------------------

    function loadDraft() {
      try {
        const saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
        if (saved && saved.variation && saved.goals) return saved;
      } catch (e) {
        /* ignore */
      }
      return { variation: { pages: [location.pathname], changes: [] }, goals: [] };
    }
    let draft = loadDraft();
    const save = () => {
      try {
        sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      } catch (e) {
        /* ignore */
      }
    };
    const variationJson = () => {
      const v = { pages: draft.variation.pages, changes: draft.variation.changes };
      if (draft.variation.css) v.css = draft.variation.css;
      if (draft.variation.redirect) v.redirect = draft.variation.redirect;
      return JSON.stringify(v, null, 2);
    };
    const preview = () => fswe && fswe.preview(variationJson());

    // ---- selector generation ------------------------------------------------------------------

    const isUnique = (selector) => {
      try {
        return doc.querySelectorAll(selector).length === 1;
      } catch (e) {
        return false;
      }
    };
    const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, '\\$&'));

    function selectorFor(el) {
      if (el.id && isUnique('#' + esc(el.id))) return '#' + esc(el.id);
      for (const attr of ['data-testid', 'data-test', 'data-cta', 'name', 'aria-label']) {
        const value = el.getAttribute(attr);
        if (value) {
          const s = el.tagName.toLowerCase() + '[' + attr + '="' + value.replace(/"/g, '\\"') + '"]';
          if (isUnique(s)) return s;
        }
      }
      const parts = [];
      let node = el;
      while (node && node.nodeType === 1 && node !== doc.documentElement) {
        if (node.id && isUnique('#' + esc(node.id))) {
          parts.unshift('#' + esc(node.id));
          break;
        }
        let part = node.tagName.toLowerCase();
        const classes = Array.from(node.classList)
          .filter((c) => !/^(is-|has-|active|hover|focus|open|fswe)/.test(c) && !/\d{3,}/.test(c))
          .slice(0, 2);
        if (classes.length) part += '.' + classes.map(esc).join('.');
        const parent = node.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
          if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
        }
        parts.unshift(part);
        const candidate = parts.join(' > ');
        if (isUnique(candidate)) return candidate;
        node = parent;
      }
      return parts.join(' > ');
    }

    // ---- UI -----------------------------------------------------------------------------------

    const host = doc.createElement('div');
    host.id = 'fswe-editor';
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
  <style>
    :host { all: initial; }
    * { box-sizing: border-box; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
    .box { position: fixed; pointer-events: none; border: 2px solid #7c3aed; background: rgba(124,58,237,.08);
           border-radius: 3px; transition: all .05s; display: none; }
    .box.sel { border-style: solid; border-color: #f59e0b; background: rgba(245,158,11,.10); }
    .tag { position: absolute; top: -22px; left: -2px; background: #7c3aed; color: #fff; font: 600 11px/1 ui-monospace, monospace;
           padding: 4px 6px; border-radius: 3px 3px 0 0; white-space: nowrap; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; }
    .panel { position: fixed; right: 16px; bottom: 16px; width: 360px; max-height: calc(100vh - 32px); overflow: auto;
             background: #fff; color: #18181b; border: 1px solid #e4e4e7; border-radius: 12px;
             box-shadow: 0 20px 50px rgba(0,0,0,.18); font-size: 13px; }
    .panel.min .body { display: none; }
    header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #e4e4e7;
             position: sticky; top: 0; background: #fff; z-index: 1; }
    header b { flex: 1; font-size: 13px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #7c3aed; }
    .body { padding: 12px; display: grid; gap: 12px; }
    section { display: grid; gap: 6px; }
    h4 { margin: 0; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: #71717a; }
    label { display: grid; gap: 3px; font-size: 12px; color: #3f3f46; }
    .row { display: flex; gap: 6px; align-items: center; }
    .row > * { flex: 1; }
    input[type=text], textarea { width: 100%; border: 1px solid #d4d4d8; border-radius: 6px; padding: 6px 8px;
             font-size: 12px; color: #18181b; background: #fff; }
    input[type=color] { width: 36px; height: 30px; padding: 2px; border: 1px solid #d4d4d8; border-radius: 6px; flex: 0 0 36px; }
    textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; resize: vertical; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    button { border: 1px solid #d4d4d8; background: #fff; color: #18181b; border-radius: 6px; padding: 6px 10px;
             font-size: 12px; font-weight: 600; cursor: pointer; }
    button:hover { background: #f4f4f5; }
    button.primary { background: #7c3aed; border-color: #7c3aed; color: #fff; }
    button.primary:hover { background: #6d28d9; }
    button.on { background: #ede9fe; border-color: #7c3aed; color: #5b21b6; }
    button.icon { padding: 4px 8px; }
    .muted { color: #71717a; font-size: 12px; margin: 0; }
    ol { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
    li { font-size: 12px; }
    li code { font-size: 11px; background: #f4f4f5; padding: 1px 4px; border-radius: 4px; word-break: break-all; }
    li button { margin-left: 4px; padding: 0 6px; font-size: 11px; }
    .check { display: flex; gap: 6px; align-items: center; }
    .hidden { display: none !important; }
    .ok { color: #15803d; font-size: 12px; }
  </style>
  <div class="box" id="hover"><span class="tag" id="hoverTag"></span></div>
  <div class="box sel" id="selected"></div>
  <div class="panel" id="panel" role="dialog" aria-label="Flagsmith visual editor">
    <header>
      <span class="dot"></span><b>Flagsmith visual editor</b>
      <button class="icon" id="min" title="Minimise">–</button>
      <button class="icon" id="exit" title="Leave the editor">Exit</button>
    </header>
    <div class="body">
      <section>
        <div class="row">
          <button class="primary" id="pick">Select an element</button>
        </div>
        <p class="muted" id="hint">Experiments are paused in this tab while you edit. Click “Select an element”, then click anything on the page.</p>
      </section>

      <section id="edit" class="hidden">
        <h4>Change this element</h4>
        <label>Selector<input type="text" id="selector" class="mono" spellcheck="false"></label>
        <label id="textWrap">Text<textarea id="text" rows="2"></textarea></label>
        <div class="row">
          <label>Text colour<span class="row"><input type="color" id="color"><input type="text" id="colorText" placeholder="unchanged"></span></label>
        </div>
        <div class="row">
          <label>Background<span class="row"><input type="color" id="bg"><input type="text" id="bgText" placeholder="unchanged"></span></label>
        </div>
        <div class="row">
          <label>Font size<input type="text" id="fontSize" placeholder="e.g. 48px"></label>
          <label id="attrWrap" class="hidden"><span id="attrName">Link</span><input type="text" id="attr"></label>
        </div>
        <label class="check"><input type="checkbox" id="hide"> Hide this element</label>
        <div class="row">
          <button class="primary" id="add">Add change</button>
          <button id="goal" title="Count clicks on this element as a conversion">Track clicks as goal</button>
        </div>
      </section>

      <section>
        <h4>Changes in this variation</h4>
        <ol id="changes"></ol>
        <p class="muted" id="none">No changes yet.</p>
      </section>

      <section>
        <h4>Targeting</h4>
        <label>Pages (comma separated, * wildcard)<input type="text" id="pages" class="mono"></label>
        <label>Split-URL test: send this variation to<input type="text" id="redirect" class="mono" placeholder="e.g. /pricing-b.html (optional)"></label>
      </section>

      <section>
        <h4>Variation value</h4>
        <p class="muted">Paste this as the value of a variation of your <b>web_*</b> multivariate flag. Give the control the same pages and no changes.</p>
        <textarea id="json" rows="8" spellcheck="false"></textarea>
        <div class="row">
          <button class="primary" id="copy">Copy JSON</button>
          <button id="load" title="Edit a variation you already have">Load pasted JSON</button>
          <button id="reset" title="Start again from the original page">Start over</button>
        </div>
        <span class="ok hidden" id="copied">Copied.</span>
      </section>

      <section id="goalsSection" class="hidden">
        <h4>Goals (value of the web_goals flag)</h4>
        <textarea id="goalsJson" rows="4" spellcheck="false" readonly></textarea>
        <button id="copyGoals">Copy goals JSON</button>
      </section>
    </div>
  </div>`;
    (doc.body || doc.documentElement).appendChild(host);

    const $ = (id) => shadow.getElementById(id);
    const hoverBox = $('hover');
    const selectedBox = $('selected');
    let picking = false;
    let selected = null;

    const inEditor = (e) => e.composedPath().includes(host);

    function place(box, el) {
      if (!el || !el.isConnected) return (box.style.display = 'none');
      const r = el.getBoundingClientRect();
      Object.assign(box.style, {
        display: 'block',
        top: r.top - 2 + 'px',
        left: r.left - 2 + 'px',
        width: r.width + 4 + 'px',
        height: r.height + 4 + 'px',
      });
    }

    function setPicking(on) {
      picking = on;
      $('pick').classList.toggle('on', on);
      $('pick').textContent = on ? 'Click an element… (Esc to cancel)' : 'Select an element';
      if (!on) hoverBox.style.display = 'none';
      doc.documentElement.style.cursor = on ? 'crosshair' : '';
    }

    const toHex = (rgb) => {
      const m = String(rgb).match(/\d+(\.\d+)?/g);
      if (!m || m.length < 3) return '#000000';
      return '#' + m.slice(0, 3).map((n) => Math.round(+n).toString(16).padStart(2, '0')).join('');
    };

    function select(el) {
      selected = el;
      place(selectedBox, el);
      const cs = getComputedStyle(el);
      $('edit').classList.remove('hidden');
      $('selector').value = selectorFor(el);
      const leaf = el.children.length === 0;
      $('textWrap').classList.toggle('hidden', !leaf && !el.textContent.trim());
      $('text').value = leaf ? el.textContent.trim() : '';
      $('text').placeholder = leaf ? '' : 'Replaces everything inside this element';
      $('color').value = toHex(cs.color);
      $('bg').value = toHex(cs.backgroundColor);
      $('colorText').value = '';
      $('bgText').value = '';
      $('fontSize').value = '';
      $('hide').checked = false;
      const attrName = el.tagName === 'A' ? 'href' : el.tagName === 'IMG' ? 'src' : /INPUT|TEXTAREA/.test(el.tagName) ? 'placeholder' : '';
      $('attrWrap').classList.toggle('hidden', !attrName);
      $('attrName').textContent = { href: 'Link (href)', src: 'Image URL (src)', placeholder: 'Placeholder' }[attrName] || '';
      $('attr').dataset.name = attrName;
      $('attr').value = attrName ? el.getAttribute(attrName) || '' : '';
      $('attr').dataset.original = $('attr').value;
      $('text').dataset.original = $('text').value;
    }

    function describe(change) {
      const bits = [];
      if ('text' in change) bits.push('text → “' + change.text.slice(0, 40) + (change.text.length > 40 ? '…' : '') + '”');
      if (change.style) bits.push('style ' + Object.keys(change.style).join(', '));
      if (change.attr) bits.push(Object.keys(change.attr).join(', '));
      if (change.hide) bits.push('hidden');
      return bits.join('; ');
    }

    function render() {
      const list = $('changes');
      list.innerHTML = '';
      draft.variation.changes.forEach((change, i) => {
        const li = doc.createElement('li');
        const code = doc.createElement('code');
        code.textContent = change.selector;
        li.append(code, ' ' + describe(change));
        const remove = doc.createElement('button');
        remove.textContent = '×';
        remove.title = 'Remove this change';
        remove.addEventListener('click', () => {
          draft.variation.changes.splice(i, 1);
          save();
          location.reload(); // simplest way to undo a DOM change
        });
        li.append(remove);
        list.append(li);
      });
      $('none').classList.toggle('hidden', draft.variation.changes.length > 0);
      $('pages').value = draft.variation.pages.join(', ');
      $('redirect').value = draft.variation.redirect || '';
      $('json').value = variationJson();
      $('goalsSection').classList.toggle('hidden', !draft.goals.length);
      $('goalsJson').value = JSON.stringify(draft.goals, null, 2);
    }

    // ---- events -------------------------------------------------------------------------------

    doc.addEventListener(
      'mousemove',
      (e) => {
        if (!picking || inEditor(e)) return;
        const el = e.target;
        place(hoverBox, el);
        $('hoverTag').textContent = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '');
      },
      true
    );
    ['click', 'mousedown', 'mouseup', 'pointerdown', 'submit'].forEach((type) =>
      doc.addEventListener(
        type,
        (e) => {
          if (!picking || inEditor(e)) return;
          e.preventDefault();
          e.stopPropagation();
          if (type === 'click') {
            setPicking(false);
            select(e.target);
          }
        },
        true
      )
    );
    doc.addEventListener('keydown', (e) => e.key === 'Escape' && setPicking(false), true);
    window.addEventListener('scroll', () => place(selectedBox, selected), true);
    window.addEventListener('resize', () => place(selectedBox, selected));

    $('pick').addEventListener('click', () => setPicking(!picking));
    $('min').addEventListener('click', () => $('panel').classList.toggle('min'));
    $('exit').addEventListener('click', () => {
      const url = new URL(location.href);
      url.searchParams.set('fs_edit', '0');
      location.href = url.href;
    });
    $('color').addEventListener('input', () => ($('colorText').value = $('color').value));
    $('bg').addEventListener('input', () => ($('bgText').value = $('bg').value));

    $('add').addEventListener('click', () => {
      const selector = $('selector').value.trim();
      if (!selector) return;
      const change = { selector };
      const text = $('text').value;
      if (!$('textWrap').classList.contains('hidden') && text !== $('text').dataset.original) change.text = text;
      const style = {};
      if ($('colorText').value.trim()) style.color = $('colorText').value.trim();
      if ($('bgText').value.trim()) style.background = $('bgText').value.trim();
      if ($('fontSize').value.trim()) style['font-size'] = $('fontSize').value.trim();
      if (Object.keys(style).length) change.style = style;
      const attrName = $('attr').dataset.name;
      if (attrName && $('attr').value !== $('attr').dataset.original) change.attr = { [attrName]: $('attr').value };
      if ($('hide').checked) change.hide = true;
      if (Object.keys(change).length === 1) {
        $('hint').textContent = 'Change the text, a colour, the font size or hide the element first.';
        return;
      }
      draft.variation.changes.push(change);
      save();
      preview();
      render();
      select(selected && selected.isConnected ? selected : doc.querySelector(selector) || doc.body);
      $('hint').textContent = 'Added. Select another element, or copy the JSON below.';
    });

    $('goal').addEventListener('click', () => {
      const selector = $('selector').value.trim();
      if (!selector) return;
      const event = (prompt('Event name for clicks on this element (must match a Flagsmith metric):', 'signup_click') || '').trim();
      if (!event || event.startsWith('$')) return;
      draft.goals.push({ event, click: selector });
      save();
      render();
    });

    $('pages').addEventListener('change', () => {
      draft.variation.pages = $('pages').value.split(',').map((s) => s.trim()).filter(Boolean);
      save();
      render();
    });
    $('redirect').addEventListener('change', () => {
      draft.variation.redirect = $('redirect').value.trim();
      save();
      render();
    });

    function copy(text) {
      const done = () => {
        $('copied').classList.remove('hidden');
        setTimeout(() => $('copied').classList.add('hidden'), 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => {});
      else {
        $('json').select();
        doc.execCommand('copy');
        done();
      }
    }
    $('copy').addEventListener('click', () => copy(variationJson()));
    $('copyGoals').addEventListener('click', () => copy($('goalsJson').value));

    $('load').addEventListener('click', () => {
      let value;
      try {
        value = JSON.parse($('json').value);
      } catch (e) {
        $('hint').textContent = 'That is not valid JSON.';
        return;
      }
      if (Array.isArray(value)) value = { changes: value };
      draft.variation = {
        pages: Array.isArray(value.pages) ? value.pages : value.pages ? [value.pages] : [location.pathname],
        changes: Array.isArray(value.changes) ? value.changes : [],
        css: typeof value.css === 'string' ? value.css : undefined,
        redirect: typeof value.redirect === 'string' ? value.redirect : undefined,
      };
      save();
      location.reload();
    });
    $('reset').addEventListener('click', () => {
      sessionStorage.removeItem(DRAFT_KEY);
      location.reload();
    });

    // Re-apply the draft after a reload, then draw the panel.
    if (draft.variation.changes.length || draft.variation.css) preview();
    render();
  }
})();
