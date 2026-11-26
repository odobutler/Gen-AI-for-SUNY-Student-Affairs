'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkAge, MINIMUM_AGE } = require('./lib/age');
const { MENU, MENU_BY_ID } = require('./lib/menu');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 10 * 1024;
const MAX_ITEMS_PER_ORDER = 6;
const MAX_QTY_PER_LINE = 4;
const UNDERAGE_LOCKOUT_MS = 24 * 60 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS = 5; // invalid/failed attempts before lockout
const ID_TYPES = new Set(['drivers_license', 'state_id', 'passport', 'military_id']);
const STATUS_FLOW = {
  received: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['picked_up', 'cancelled'],
  picked_up: [],
  cancelled: [],
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

function token() {
  return crypto.randomBytes(24).toString('base64url');
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function createApp(options = {}) {
  const barPin = String(options.barPin ?? process.env.BAR_PIN ?? '2121');
  const now = options.now ?? (() => new Date());

  const patrons = new Map(); // patronToken -> patron
  const barSessions = new Set(); // bar staff tokens
  const orders = new Map(); // orderId -> order
  const deviceLocks = new Map(); // deviceId -> { failures, lockedUntil }
  const patronStreams = new Map(); // patronToken -> Set<res>
  const barStreams = new Set();
  let orderSeq = 100;

  // ---------- helpers ----------
  function publicOrder(order, { forBar = false } = {}) {
    const base = {
      id: order.id,
      number: order.number,
      pickupCode: order.pickupCode,
      items: order.items,
      total: order.total,
      status: order.status,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
    if (forBar) {
      const p = order.patron;
      base.patron = {
        name: p.name,
        dob: p.dob,
        age: p.age,
        idType: p.idType,
        idLast4: p.idLast4,
      };
      base.idChecked = order.idChecked;
    }
    return base;
  }

  function sse(res, event, data) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  function broadcastOrder(order) {
    for (const res of patronStreams.get(order.patronToken) || []) {
      sse(res, 'order', publicOrder(order));
    }
    for (const res of barStreams) sse(res, 'order', publicOrder(order, { forBar: true }));
  }

  function openStream(req, res, set) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');
    set.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      clearInterval(ping);
      set.delete(res);
    });
  }

  function getDevice(req, res) {
    const cookies = parseCookies(req.headers.cookie);
    let id = cookies.nc_device;
    if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
      id = token();
      res.setHeader(
        'Set-Cookie',
        `nc_device=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`
      );
    }
    return id;
  }

  function lockState(deviceId) {
    const lock = deviceLocks.get(deviceId);
    if (lock && lock.lockedUntil && lock.lockedUntil > now().getTime()) return lock;
    return null;
  }

  function recordFailure(deviceId, { hardLock = false } = {}) {
    const lock = deviceLocks.get(deviceId) || { failures: 0, lockedUntil: 0 };
    lock.failures += 1;
    if (hardLock || lock.failures >= MAX_VERIFY_ATTEMPTS) {
      lock.lockedUntil = now().getTime() + UNDERAGE_LOCKOUT_MS;
    }
    deviceLocks.set(deviceId, lock);
    return lock;
  }

  function authPatron(req, url) {
    const auth = req.headers.authorization || '';
    const t = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('token');
    return t && patrons.has(t) ? { token: t, patron: patrons.get(t) } : null;
  }

  function authBar(req, url) {
    const auth = req.headers.authorization || '';
    const t = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('token');
    return t && barSessions.has(t) ? t : null;
  }

  // ---------- route handlers ----------
  async function handleVerify(req, res) {
    const deviceId = getDevice(req, res);
    if (lockState(deviceId)) {
      return sendJson(res, 403, {
        error: 'locked',
        message:
          'Age verification is locked on this device. Please see a staff member with a valid ID.',
      });
    }
    const body = await readJson(req);
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
    const idType = body.idType;
    const idLast4 = typeof body.idLast4 === 'string' ? body.idLast4.trim() : '';

    const problems = [];
    if (name.length < 2) problems.push('Enter your name as it appears on your ID.');
    if (!ID_TYPES.has(idType)) problems.push('Choose a valid ID type.');
    if (!/^[A-Za-z0-9]{4}$/.test(idLast4)) problems.push('Enter the last 4 characters of your ID number.');
    if (body.attest !== true) problems.push('You must confirm the information matches your ID.');

    const result = checkAge(body.dob, now());
    if (result.reason === 'invalid_dob') problems.push('Enter a valid date of birth.');

    if (problems.length) {
      recordFailure(deviceId);
      return sendJson(res, 400, { error: 'invalid', problems });
    }
    if (result.reason === 'underage') {
      // Lock the device so the user can't simply retry with a different birthday.
      recordFailure(deviceId, { hardLock: true });
      return sendJson(res, 403, {
        error: 'underage',
        message: `You must be ${MINIMUM_AGE} or older to order alcohol.`,
      });
    }

    const patronToken = token();
    const patron = {
      name,
      dob: body.dob.trim(),
      age: result.age,
      idType,
      idLast4: idLast4.toUpperCase(),
      verifiedAt: now().toISOString(),
    };
    patrons.set(patronToken, patron);
    deviceLocks.delete(deviceId);
    return sendJson(res, 200, { token: patronToken, patron: { name, age: result.age } });
  }

  async function handleCreateOrder(req, res, url) {
    const session = authPatron(req, url);
    if (!session) return sendJson(res, 401, { error: 'unauthorized' });
    const body = await readJson(req);
    if (!Array.isArray(body.items) || !body.items.length) {
      return sendJson(res, 400, { error: 'invalid', message: 'Your cart is empty.' });
    }

    const merged = new Map();
    for (const line of body.items) {
      const item = line && MENU_BY_ID.get(line.id);
      const qty = Number(line && line.qty);
      if (!item || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_LINE) {
        return sendJson(res, 400, { error: 'invalid', message: 'Invalid item in cart.' });
      }
      merged.set(item.id, (merged.get(item.id) || 0) + qty);
    }
    const items = [];
    let count = 0;
    let total = 0;
    for (const [id, qty] of merged) {
      const item = MENU_BY_ID.get(id);
      if (qty > MAX_QTY_PER_LINE) {
        return sendJson(res, 400, { error: 'invalid', message: `Max ${MAX_QTY_PER_LINE} of each drink.` });
      }
      count += qty;
      total += qty * item.price;
      items.push({ id, name: item.name, qty, price: item.price });
    }
    if (count > MAX_ITEMS_PER_ORDER) {
      return sendJson(res, 400, {
        error: 'invalid',
        message: `Max ${MAX_ITEMS_PER_ORDER} drinks per order.`,
      });
    }

    const id = crypto.randomUUID();
    const stamp = now().toISOString();
    const order = {
      id,
      number: ++orderSeq,
      pickupCode: String(crypto.randomInt(1000, 10000)),
      patronToken: session.token,
      patron: session.patron,
      items,
      total,
      status: 'received',
      idChecked: false,
      createdAt: stamp,
      updatedAt: stamp,
    };
    orders.set(id, order);
    broadcastOrder(order);
    return sendJson(res, 201, { order: publicOrder(order) });
  }

  function handleMyOrders(req, res, url) {
    const session = authPatron(req, url);
    if (!session) return sendJson(res, 401, { error: 'unauthorized' });
    const mine = [...orders.values()]
      .filter((o) => o.patronToken === session.token)
      .map((o) => publicOrder(o));
    return sendJson(res, 200, { orders: mine });
  }

  async function handleBarLogin(req, res) {
    const body = await readJson(req);
    if (!safeEqual(body.pin ?? '', barPin)) {
      return sendJson(res, 401, { error: 'unauthorized', message: 'Wrong PIN.' });
    }
    const t = token();
    barSessions.add(t);
    return sendJson(res, 200, { token: t });
  }

  function handleBarOrders(req, res, url) {
    if (!authBar(req, url)) return sendJson(res, 401, { error: 'unauthorized' });
    const list = [...orders.values()].map((o) => publicOrder(o, { forBar: true }));
    return sendJson(res, 200, { orders: list });
  }

  async function handleBarStatus(req, res, url, orderId) {
    if (!authBar(req, url)) return sendJson(res, 401, { error: 'unauthorized' });
    const order = orders.get(orderId);
    if (!order) return sendJson(res, 404, { error: 'not_found' });
    const body = await readJson(req);
    const next = body.status;
    if (!(STATUS_FLOW[order.status] || []).includes(next)) {
      return sendJson(res, 409, {
        error: 'bad_transition',
        message: `Cannot move order from ${order.status} to ${next}.`,
      });
    }
    if (next === 'picked_up') {
      if (body.idChecked !== true) {
        return sendJson(res, 400, {
          error: 'id_check_required',
          message: 'Check the physical ID before handing over the drink.',
        });
      }
      if (String(body.pickupCode || '') !== order.pickupCode) {
        return sendJson(res, 400, { error: 'bad_code', message: 'Pickup code does not match.' });
      }
      order.idChecked = true;
    }
    order.status = next;
    order.updatedAt = now().toISOString();
    broadcastOrder(order);
    return sendJson(res, 200, { order: publicOrder(order, { forBar: true }) });
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    if (rel === '/bar') rel = '/bar.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('Not found');
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    });
  }

  // ---------- router ----------
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (req.method === 'GET' && p === '/api/menu') {
        return sendJson(res, 200, { menu: MENU, minimumAge: MINIMUM_AGE });
      }
      if (req.method === 'POST' && p === '/api/verify') return await handleVerify(req, res);
      if (req.method === 'POST' && p === '/api/orders') return await handleCreateOrder(req, res, url);
      if (req.method === 'GET' && p === '/api/orders') return handleMyOrders(req, res, url);
      if (req.method === 'GET' && p === '/api/events') {
        const session = authPatron(req, url);
        if (!session) return sendJson(res, 401, { error: 'unauthorized' });
        if (!patronStreams.has(session.token)) patronStreams.set(session.token, new Set());
        return openStream(req, res, patronStreams.get(session.token));
      }
      if (req.method === 'POST' && p === '/api/bar/login') return await handleBarLogin(req, res);
      if (req.method === 'GET' && p === '/api/bar/orders') return handleBarOrders(req, res, url);
      if (req.method === 'GET' && p === '/api/bar/events') {
        if (!authBar(req, url)) return sendJson(res, 401, { error: 'unauthorized' });
        return openStream(req, res, barStreams);
      }
      const statusMatch = /^\/api\/bar\/orders\/([0-9a-f-]{36})\/status$/.exec(p);
      if (req.method === 'POST' && statusMatch) {
        return await handleBarStatus(req, res, url, statusMatch[1]);
      }
      if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'not_found' });
      if (req.method === 'GET') return serveStatic(req, res, url);
      res.writeHead(405);
      res.end();
    } catch (err) {
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || 'server_error' });
      else res.end();
    }
  });

  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => {
    console.log(`Nightcap running:  customer app  http://localhost:${port}/`);
    console.log(`                   bartender     http://localhost:${port}/bar  (PIN: ${process.env.BAR_PIN ? '[from BAR_PIN]' : '2121'})`);
  });
}

module.exports = { createApp };
