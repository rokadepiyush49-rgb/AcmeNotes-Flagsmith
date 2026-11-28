// Demo-only helpers for Acme Eats: a tiny cart, and a status bar that shows which
// variations this browser got. A real site needs only fs-web-experiments.js.
(function () {
  // ---- cart (sessionStorage) ----
  var KEY = 'acme_cart';
  var read = function () {
    try { return JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { return []; }
  };
  var write = function (items) {
    try { sessionStorage.setItem(KEY, JSON.stringify(items)); } catch (e) { /* ignore */ }
  };
  function renderCart() {
    var items = read();
    var bar = document.getElementById('cart-bar');
    if (bar) {
      var total = items.reduce(function (s, i) { return s + i.price; }, 0);
      bar.classList.toggle('show', items.length > 0);
      document.body.classList.toggle('has-cart', items.length > 0);
      document.getElementById('cart-count').textContent =
        items.length + (items.length === 1 ? ' item' : ' items') + ' · ₹' + total;
    }
    var lines = document.getElementById('order-lines');
    if (lines && items.length) {
      var sum = 0;
      lines.innerHTML = items.map(function (i) {
        sum += i.price;
        return '<div class="line"><span>' + i.name + '</span><span>₹' + i.price + '</span></div>';
      }).join('') +
        '<div class="line"><span>Delivery fee</span><span>₹25</span></div>' +
        '<div class="line total"><span>To pay</span><span>₹' + (sum + 25) + '</span></div>';
    }
  }
  document.addEventListener('click', function (e) {
    var add = e.target.closest && e.target.closest('[data-cta="add"]');
    if (!add) return;
    var items = read();
    items.push({ name: add.getAttribute('data-name'), price: Number(add.getAttribute('data-price')) });
    write(items);
    renderCart();
  });
  if (/\/thanks\.html$/.test(location.pathname)) write([]);
  renderCart();

  // ---- status bar ----
  var fswe = window.fswe;
  if (!fswe || fswe.editing) return;
  try { if (sessionStorage.getItem('acme_hide_bar')) return; } catch (e) { /* ignore */ }
  var bar = document.createElement('div');
  bar.className = 'demo-bar';
  bar.innerHTML = '<span class="grow">Loading experiments…</span>';
  document.body.appendChild(bar);

  fswe.ready.then(function (variants) {
    var names = Object.keys(variants);
    var parts = names.length
      ? names.map(function (name) {
          var v = variants[name];
          return '<code>' + name.replace(/^web_/, '') + '</code> ' + (v.variant || (v.inExperiment ? '' : 'on'));
        })
      : ['no web_* flags (did you run <code>npm run setup</code>?)'];
    bar.innerHTML =
      '<span class="grow" title="Visitor ' + fswe.identity + '">' + parts.join(' · ') + '</span>' +
      '<button type="button" id="new-visitor" title="Forget this visitor and get re-assigned">New visitor</button>' +
      '<a href="?fs_edit=1" title="Open the visual editor">Edit</a>' +
      '<button type="button" id="hide-bar" aria-label="Hide this bar for this tab">×</button>';
    document.getElementById('hide-bar').addEventListener('click', function () {
      try { sessionStorage.setItem('acme_hide_bar', '1'); } catch (e) { /* ignore */ }
      bar.remove();
    });
    document.getElementById('new-visitor').addEventListener('click', function () {
      fswe.reset();
      write([]);
      location.href = location.pathname;
    });
  });
})();
