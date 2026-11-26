'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkAge } = require('../lib/age');
const { createApp } = require('../server');

const NOW = new Date(2026, 10, 26, 22, 0, 0); // Nov 26, 2026 local time

test('age: turns 21 today is allowed, tomorrow is not', () => {
  assert.equal(checkAge('2005-11-26', NOW).ok, true);
  assert.equal(checkAge('2005-11-27', NOW).reason, 'underage');
  assert.equal(checkAge('2005-12-01', NOW).reason, 'underage');
  assert.equal(checkAge('1990-01-01', NOW).age, 36);
});

test('age: rejects malformed or impossible dates', () => {
  for (const bad of ['', '2001-02-30', '11/26/2000', '2000-13-01', null, 42, '1850-01-01', '2030-01-01']) {
    assert.equal(checkAge(bad, NOW).ok, false, String(bad));
  }
});

async function withServer(fn) {
  const server = createApp({ barPin: '9999', now: () => NOW });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

async function call(base, path, { method = 'GET', body, token, cookie } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie') };
}

const adult = { name: 'Alex Rivera', dob: '1995-06-15', idType: 'drivers_license', idLast4: 'a12b', attest: true };

test('underage user is rejected and the device is locked out', async () => {
  await withServer(async (base) => {
    const first = await call(base, '/api/verify', { method: 'POST', body: { ...adult, dob: '2006-01-01' } });
    assert.equal(first.status, 403);
    assert.equal(first.data.error, 'underage');
    const cookie = first.cookie.split(';')[0];

    // Retrying with an older birthday from the same device is blocked.
    const retry = await call(base, '/api/verify', { method: 'POST', body: adult, cookie });
    assert.equal(retry.status, 403);
    assert.equal(retry.data.error, 'locked');
  });
});

test('verification requires attestation and ID details', async () => {
  await withServer(async (base) => {
    const r = await call(base, '/api/verify', { method: 'POST', body: { dob: '1990-01-01' } });
    assert.equal(r.status, 400);
    assert.ok(r.data.problems.length >= 3);
  });
});

test('ordering requires verification', async () => {
  await withServer(async (base) => {
    const r = await call(base, '/api/orders', { method: 'POST', body: { items: [{ id: 'ipa', qty: 1 }] } });
    assert.equal(r.status, 401);
  });
});

test('full flow: order -> ready alert via SSE -> ID-checked pickup', async () => {
  await withServer(async (base) => {
    const v = await call(base, '/api/verify', { method: 'POST', body: adult });
    assert.equal(v.status, 200);
    const token = v.data.token;

    // Limits are enforced server-side.
    const tooMany = await call(base, '/api/orders', { method: 'POST', token, body: { items: [{ id: 'ipa', qty: 4 }, { id: 'lager', qty: 3 }] } });
    assert.equal(tooMany.status, 400);

    const o = await call(base, '/api/orders', {
      method: 'POST', token,
      body: { items: [{ id: 'margarita', qty: 2 }, { id: 'water', qty: 1 }], total: 1 },
    });
    assert.equal(o.status, 201);
    assert.equal(o.data.order.total, 2 * 1300 + 300); // client-sent total ignored
    const order = o.data.order;

    // Customer subscribes to live updates.
    const ctrl = new AbortController();
    const stream = await fetch(`${base}/api/events?token=${token}`, { signal: ctrl.signal });
    const reader = stream.body.getReader();
    const readyEvent = (async () => {
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return null;
        buf += new TextDecoder().decode(value);
        for (const chunk of buf.split('\n\n')) {
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (line && JSON.parse(line.slice(6)).status === 'ready') return JSON.parse(line.slice(6));
        }
      }
    })();

    const badLogin = await call(base, '/api/bar/login', { method: 'POST', body: { pin: '0000' } });
    assert.equal(badLogin.status, 401);
    const bar = (await call(base, '/api/bar/login', { method: 'POST', body: { pin: '9999' } })).data.token;

    const board = await call(base, '/api/bar/orders', { token: bar });
    assert.equal(board.data.orders[0].patron.dob, '1995-06-15');

    const skip = await call(base, `/api/bar/orders/${order.id}/status`, { method: 'POST', token: bar, body: { status: 'picked_up' } });
    assert.equal(skip.status, 409);

    assert.equal((await call(base, `/api/bar/orders/${order.id}/status`, { method: 'POST', token: bar, body: { status: 'preparing' } })).status, 200);
    assert.equal((await call(base, `/api/bar/orders/${order.id}/status`, { method: 'POST', token: bar, body: { status: 'ready' } })).status, 200);

    const evt = await readyEvent;
    assert.equal(evt.id, order.id);
    assert.equal(evt.status, 'ready');
    assert.equal(evt.patron, undefined); // customer stream doesn't leak bar-only fields
    ctrl.abort();

    const noId = await call(base, `/api/bar/orders/${order.id}/status`, {
      method: 'POST', token: bar, body: { status: 'picked_up', pickupCode: order.pickupCode },
    });
    assert.equal(noId.data.error, 'id_check_required');
    const wrongCode = await call(base, `/api/bar/orders/${order.id}/status`, {
      method: 'POST', token: bar, body: { status: 'picked_up', idChecked: true, pickupCode: 'nope' },
    });
    assert.equal(wrongCode.data.error, 'bad_code');
    const done = await call(base, `/api/bar/orders/${order.id}/status`, {
      method: 'POST', token: bar, body: { status: 'picked_up', idChecked: true, pickupCode: order.pickupCode },
    });
    assert.equal(done.status, 200);
    assert.equal(done.data.order.status, 'picked_up');
  });
});
