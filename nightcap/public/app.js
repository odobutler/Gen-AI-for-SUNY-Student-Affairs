'use strict';

const $ = (id) => document.getElementById(id);
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const STATUS_LABEL = {
  received: 'Received',
  preparing: 'Being made',
  ready: 'Ready for pickup',
  picked_up: 'Picked up',
  cancelled: 'Cancelled',
};
const STEPS = ['received', 'preparing', 'ready', 'picked_up'];

const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* private mode */ } },
  del(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
};

const state = {
  menu: [],
  category: null,
  cart: new Map(), // id -> qty
  session: store.get('nc_session'), // { token, patron }
  orders: new Map(),
  alerted: new Set(store.get('nc_alerted') || []),
  events: null,
};

// ---------- API ----------
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.session) headers.Authorization = `Bearer ${state.session.token}`;
  const res = await fetch(path, { ...opts, headers, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || 'Request failed'), { status: res.status, data });
  return data;
}

// ---------- views ----------
const VIEWS = ['ageGate', 'menuView', 'checkoutView', 'ordersView', 'lockedView'];
function show(view) {
  for (const v of VIEWS) $(v).classList.toggle('hidden', v !== view);
  $('cartbar').classList.toggle('hidden', view !== 'menuView' || cartCount() === 0);
  $('ordersBtn').classList.toggle('hidden', !state.session || view === 'ordersView' || view === 'ageGate');
  window.scrollTo(0, 0);
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 3000);
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

// ---------- age gate ----------
function setupAgeGate(minAge) {
  $('minAge').textContent = minAge;
  // Can't pick a birthday that would make someone underage — a UX hint only; the server enforces it.
  const d = new Date();
  d.setFullYear(d.getFullYear() - minAge);
  $('dob').max = d.toISOString().slice(0, 10);
  $('dob').min = '1900-01-01';

  $('verifyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('verifyError');
    err.classList.add('hidden');
    try {
      const data = await api('/api/verify', {
        method: 'POST',
        body: JSON.stringify({
          name: $('name').value,
          dob: $('dob').value,
          idType: $('idType').value,
          idLast4: $('idLast4').value,
          attest: $('attest').checked,
        }),
      });
      state.session = data;
      store.set('nc_session', data);
      startEvents();
      renderMenu();
      show('menuView');
    } catch (ex) {
      if (ex.data && (ex.data.error === 'underage' || ex.data.error === 'locked')) {
        $('lockedMsg').textContent = ex.data.message;
        show('lockedView');
        return;
      }
      err.replaceChildren();
      if (ex.data && ex.data.problems) {
        err.append(el('ul', {}, ...ex.data.problems.map((p) => el('li', {}, p))));
      } else {
        err.textContent = ex.message;
      }
      err.classList.remove('hidden');
    }
  });
}

// ---------- menu & cart ----------
function cartCount() {
  let n = 0;
  for (const q of state.cart.values()) n += q;
  return n;
}
function cartTotal() {
  let t = 0;
  for (const [id, q] of state.cart) t += q * state.menu.find((m) => m.id === id).price;
  return t;
}

function updateCartBar() {
  const n = cartCount();
  $('cartTotal').textContent = money(cartTotal());
  $('cartCount').textContent = `${n} drink${n === 1 ? '' : 's'}`;
  $('cartbar').classList.toggle('hidden', n === 0 || $('menuView').classList.contains('hidden'));
}

function changeQty(id, delta) {
  const next = (state.cart.get(id) || 0) + delta;
  if (delta > 0 && cartCount() >= 6) return toast('Max 6 drinks per order');
  if (next > 4) return toast('Max 4 of the same drink');
  if (next <= 0) state.cart.delete(id);
  else state.cart.set(id, next);
  renderMenu();
}

function renderMenu() {
  $('hiName').textContent = state.session.patron.name.split(' ')[0];
  const cats = [...new Set(state.menu.map((m) => m.category))];
  if (!state.category) state.category = cats[0];
  $('tabs').replaceChildren(
    ...cats.map((c) =>
      el('button', { class: c === state.category ? 'active' : '', onclick: () => { state.category = c; renderMenu(); } }, c)
    )
  );
  $('menuList').replaceChildren(
    ...state.menu
      .filter((m) => m.category === state.category)
      .map((m) => {
        const q = state.cart.get(m.id) || 0;
        return el(
          'div',
          { class: 'item' },
          el('div', {}, el('div', { class: 'name' }, m.name), el('div', { class: 'desc' }, m.desc), el('div', { class: 'price' }, money(m.price))),
          el(
            'div',
            { class: 'qty' },
            el('button', { class: 'ghost', 'aria-label': `Remove ${m.name}`, onclick: () => changeQty(m.id, -1), ...(q ? {} : { disabled: '' }) }, '−'),
            el('span', {}, String(q)),
            el('button', { 'aria-label': `Add ${m.name}`, onclick: () => changeQty(m.id, 1) }, '+')
          )
        );
      })
  );
  updateCartBar();
}

function renderCheckout() {
  const lines = [...state.cart].map(([id, q]) => {
    const m = state.menu.find((x) => x.id === id);
    return el('div', { class: 'row' }, el('span', {}, `${q} × ${m.name}`), el('span', {}, money(q * m.price)));
  });
  lines.push(el('div', { class: 'row total' }, el('span', {}, 'Total'), el('span', {}, money(cartTotal()))));
  $('checkoutLines').replaceChildren(...lines);
  $('checkoutError').classList.add('hidden');
}

async function placeOrder() {
  const btn = $('payBtn');
  btn.disabled = true;
  try {
    const items = [...state.cart].map(([id, qty]) => ({ id, qty }));
    const { order } = await api('/api/orders', { method: 'POST', body: JSON.stringify({ items }) });
    state.orders.set(order.id, order);
    state.cart.clear();
    askNotificationPermission();
    renderOrders();
    show('ordersView');
  } catch (ex) {
    if (ex.status === 401) return resetSession();
    $('checkoutError').textContent = ex.message;
    $('checkoutError').classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

// ---------- orders & live status ----------
function renderOrders() {
  const list = [...state.orders.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!list.length) {
    $('orderList').replaceChildren(el('div', { class: 'card muted' }, 'No orders yet.'));
    return;
  }
  $('orderList').replaceChildren(
    ...list.map((o) => {
      const idx = STEPS.indexOf(o.status);
      const steps = o.status === 'cancelled'
        ? el('p', { class: 'error' }, 'This order was cancelled. Please see the bar.')
        : el('div', { class: 'steps' }, ...STEPS.map((s, i) =>
            el('div', { class: `step ${i <= idx ? 'done' : ''} ${i === idx ? 'current' : ''}` }, el('div', { class: 'dot' }), STATUS_LABEL[s])));
      return el(
        'div',
        { class: `card order ${o.status}` },
        el('div', { class: 'order-head' }, el('strong', {}, `Order #${o.number}`), el('span', { class: `pill ${o.status}` }, STATUS_LABEL[o.status])),
        el('div', { class: 'muted', style: 'font-size:14px;margin-top:6px' }, o.items.map((i) => `${i.qty}× ${i.name}`).join(', ') + ` · ${money(o.total)}`),
        steps,
        o.status === 'ready' || o.status === 'preparing' || o.status === 'received'
          ? el('div', {}, el('div', { class: 'muted', style: 'text-align:center;font-size:13px;margin-top:10px' }, 'Pickup code'), el('div', { class: 'code' }, o.pickupCode))
          : ''
      );
    })
  );
}

function onOrderUpdate(order) {
  const prev = state.orders.get(order.id);
  state.orders.set(order.id, order);
  renderOrders();
  if (order.status === 'ready' && !state.alerted.has(order.id)) {
    state.alerted.add(order.id);
    store.set('nc_alerted', [...state.alerted]);
    drinkReadyAlert(order);
  } else if (prev && prev.status !== order.status && order.status === 'preparing') {
    toast(`Order #${order.number} is being made 🍸`);
  } else if (prev && prev.status !== order.status && order.status === 'cancelled') {
    toast(`Order #${order.number} was cancelled`);
  }
}

function startEvents() {
  if (state.events || !state.session) return;
  // Load current orders, then subscribe for live updates.
  api('/api/orders')
    .then(({ orders }) => { for (const o of orders) state.orders.set(o.id, o); renderOrders(); })
    .catch((ex) => { if (ex.status === 401) resetSession(); });
  const es = new EventSource(`/api/events?token=${encodeURIComponent(state.session.token)}`);
  es.addEventListener('order', (e) => onOrderUpdate(JSON.parse(e.data)));
  es.onerror = () => {
    // EventSource reconnects automatically; if the session is gone the server answers 401
    // and the browser gives up (readyState CLOSED).
    if (es.readyState === EventSource.CLOSED) {
      state.events = null;
      api('/api/orders').catch((ex) => { if (ex.status === 401) resetSession(); });
    }
  };
  state.events = es;
}

// ---------- "drink ready" alert ----------
function askNotificationPermission() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().then(updateNotifyButton);
  }
}
function updateNotifyButton() {
  const supported = 'Notification' in window;
  $('enableNotify').classList.toggle('hidden', !supported || Notification.permission !== 'default');
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.25, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.2);
    });
  } catch { /* audio blocked */ }
}

function drinkReadyAlert(order) {
  $('readyCode').textContent = order.pickupCode;
  $('readyNumber').textContent = `Order #${order.number}`;
  $('readyAlert').classList.remove('hidden');
  if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 600]);
  beep();
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification('Your drink is ready! 🍹', {
        body: `Order #${order.number} — pickup code ${order.pickupCode}. Bring your ID.`,
        tag: `order-${order.id}`,
        requireInteraction: true,
      });
    } catch { /* some mobile browsers only allow SW notifications */ }
  }
  const original = document.title;
  document.title = '🍹 Drink ready!';
  setTimeout(() => { document.title = original; }, 15000);
}

function resetSession() {
  store.del('nc_session');
  state.session = null;
  if (state.events) state.events.close();
  state.events = null;
  state.orders.clear();
  show('ageGate');
}

// ---------- boot ----------
async function boot() {
  const { menu, minimumAge } = await api('/api/menu');
  state.menu = menu;
  setupAgeGate(minimumAge);

  $('checkoutBtn').onclick = () => { renderCheckout(); show('checkoutView'); };
  $('backBtn').onclick = () => { renderMenu(); show('menuView'); };
  $('payBtn').onclick = placeOrder;
  $('orderMore').onclick = () => { renderMenu(); show('menuView'); };
  $('ordersBtn').onclick = () => { renderOrders(); show('ordersView'); };
  $('dismissAlert').onclick = () => { $('readyAlert').classList.add('hidden'); if (navigator.vibrate) navigator.vibrate(0); };
  $('enableNotify').onclick = askNotificationPermission;
  updateNotifyButton();

  if (state.session) {
    startEvents();
    renderMenu();
    show('menuView');
  } else {
    show('ageGate');
  }
}

boot().catch(() => toast('Could not reach the bar. Check your connection.'));
