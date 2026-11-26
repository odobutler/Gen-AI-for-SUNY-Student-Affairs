'use strict';

const $ = (id) => document.getElementById(id);
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const ID_LABEL = {
  drivers_license: "Driver's license",
  state_id: 'State ID',
  passport: 'Passport',
  military_id: 'Military ID',
};

let barToken = null;
try { barToken = sessionStorage.getItem('nc_bar'); } catch { /* ignore */ }
const orders = new Map();
const fresh = new Set();
let pickupOrder = null;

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

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(barToken ? { Authorization: `Bearer ${barToken}` } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || 'Request failed'), { status: res.status, data });
  return data;
}

function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 660;
    g.gain.setValueAtTime(0.2, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.4);
  } catch { /* ignore */ }
}

async function setStatus(order, status, extra = {}) {
  try {
    const { order: updated } = await api(`/api/bar/orders/${order.id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, ...extra }),
    });
    orders.set(updated.id, updated);
    render();
    return null;
  } catch (ex) {
    if (ex.status === 401) logout();
    return ex.message;
  }
}

function ticket(o) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(o.createdAt)) / 60000));
  const actions = [];
  if (o.status === 'received') actions.push(el('button', { class: 'small', onclick: () => setStatus(o, 'preparing') }, 'Start making'));
  if (o.status === 'preparing') actions.push(el('button', { class: 'small', onclick: () => setStatus(o, 'ready') }, 'Mark ready — alert guest'));
  if (o.status === 'ready') actions.push(el('button', { class: 'small', onclick: () => openPickup(o) }, 'Check ID & hand off'));
  actions.push(el('button', { class: 'small ghost', onclick: () => { if (confirm(`Cancel order #${o.number}?`)) setStatus(o, 'cancelled'); } }, 'Cancel'));

  return el(
    'div',
    { class: `ticket ${fresh.has(o.id) ? 'new' : ''}` },
    el('div', { class: 'order-head' }, el('strong', {}, `#${o.number}`), el('span', { class: 'muted', style: 'font-size:13px' }, `${mins} min ago`)),
    el('ul', {}, ...o.items.map((i) => el('li', {}, `${i.qty} × ${i.name}`))),
    el('div', { class: 'who' }, `${o.patron.name} · `, el('span', { class: 'age-badge' }, `${o.patron.age} · ID check at pickup`), ` · ${money(o.total)}`),
    el('div', { class: 'actions' }, ...actions)
  );
}

function render() {
  for (const status of ['received', 'preparing', 'ready']) {
    const list = [...orders.values()]
      .filter((o) => o.status === status)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    $(`col-${status}`).replaceChildren(...(list.length ? list.map(ticket) : [el('div', { class: 'muted' }, '—')]));
    $(`cnt-${status}`).textContent = list.length ? `(${list.length})` : '';
  }
  fresh.clear();
}

function openPickup(o) {
  pickupOrder = o;
  $('pdNumber').textContent = `#${o.number}`;
  $('pdName').textContent = o.patron.name;
  $('pdDob').textContent = o.patron.dob;
  $('pdAge').textContent = `age ${o.patron.age}`;
  $('pdId').textContent = `${ID_LABEL[o.patron.idType] || o.patron.idType} ending ${o.patron.idLast4}`;
  $('pdCode').value = '';
  $('pdChecked').checked = false;
  $('pdError').classList.add('hidden');
  $('pickupDialog').showModal();
}

$('pdCancel').onclick = () => $('pickupDialog').close();
$('pickupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = await setStatus(pickupOrder, 'picked_up', {
    idChecked: $('pdChecked').checked,
    pickupCode: $('pdCode').value.trim(),
  });
  if (err) {
    $('pdError').textContent = err;
    $('pdError').classList.remove('hidden');
  } else {
    $('pickupDialog').close();
  }
});

let es = null;
function startBoard() {
  $('loginView').classList.add('hidden');
  $('boardView').classList.remove('hidden');
  api('/api/bar/orders')
    .then((data) => { for (const o of data.orders) orders.set(o.id, o); render(); })
    .catch((ex) => { if (ex.status === 401) logout(); });
  es = new EventSource(`/api/bar/events?token=${encodeURIComponent(barToken)}`);
  es.addEventListener('order', (e) => {
    const o = JSON.parse(e.data);
    if (!orders.has(o.id)) { fresh.add(o.id); chime(); }
    orders.set(o.id, o);
    render();
  });
  es.onopen = () => { $('live').textContent = '● Live'; };
  es.onerror = () => { $('live').textContent = 'Reconnecting…'; };
  setInterval(render, 60000); // refresh "x min ago"
}

function logout() {
  if (es) es.close();
  barToken = null;
  try { sessionStorage.removeItem('nc_bar'); } catch { /* ignore */ }
  $('boardView').classList.add('hidden');
  $('loginView').classList.remove('hidden');
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { token } = await api('/api/bar/login', { method: 'POST', body: JSON.stringify({ pin: $('pin').value }) });
    barToken = token;
    try { sessionStorage.setItem('nc_bar', token); } catch { /* ignore */ }
    startBoard();
  } catch (ex) {
    $('loginError').textContent = ex.message;
    $('loginError').classList.remove('hidden');
  }
});

if (barToken) startBoard();
