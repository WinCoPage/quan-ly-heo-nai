const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const testUrl = process.env.FATTENING_ARCHIVE_TEST_DATABASE_URL;
if (!testUrl) {
  test('fattening batch code API requires an isolated local database', { skip: true }, () => {});
} else {
  const parsed = new URL(testUrl);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55439' ||
      parsed.pathname !== '/fattening_archive_test' || process.env.ALLOW_FATTENING_ARCHIVE_TEST_DB !== '1') {
    throw new Error('Fattening batch code tests require the explicitly authorized isolated local test database.');
  }
  process.env.DATABASE_URL = testUrl;
  process.env.PGSSL_DISABLE = '1';
  process.env.JWT_SECRET = `TestOnlyAa19${randomBytes(48).toString('base64url')}`;
  process.env.NODE_ENV = 'test';

  const bcrypt = require('bcryptjs');
  const db = require('../db');
  const app = require('../server');

  test('batch creation generates DDMMYYYYCnumber and rejects repeated farm, date and barn', async () => {
    const suffix = randomBytes(6).toString('hex');
    const password = 'BatchCodeTestPassword123!';
    const username = `batchcode_${suffix}`;
    const ids = { user: null, farm: null, barn: null, batches: [] };
    let server;
    try {
      await db.ready;
      ids.user = (await db.prepare(
        'INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, ?, ?) RETURNING id'
      ).run(username, bcrypt.hashSync(password, 4), 'market_staff', 'approved')).lastInsertRowid;
      ids.farm = (await db.prepare(
        'INSERT INTO farms (name, market_staff_id) VALUES (?, ?) RETURNING id'
      ).run(`Batch code farm ${suffix}`, ids.user)).lastInsertRowid;
      ids.barn = (await db.prepare(
        "INSERT INTO barns (farm_id, code, name) VALUES (?, ?, ?) RETURNING id"
      ).run(ids.farm, 'C5', 'Chuồng 5')).lastInsertRowid;

      server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      const base = `http://127.0.0.1:${server.address().port}/api`;
      async function request(path, method = 'GET', body, token) {
        const response = await fetch(base + path, {
          method,
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const data = (response.headers.get('content-type') || '').includes('application/json')
          ? await response.json() : null;
        return { status: response.status, data };
      }

      const login = await request('/auth/login', 'POST', { username, password });
      assert.equal(login.status, 200, JSON.stringify(login.data));
      const createBody = {
        farm_id: ids.farm, barn_id: ids.barn, arrival_date: '2026-12-03',
        batch_code: 'client-supplied-code',
      };
      const created = await request('/fattening/batches', 'POST', createBody, login.data.token);
      assert.equal(created.status, 201, JSON.stringify(created.data));
      assert.equal(created.data.batch_code, '03122026C5');
      ids.batches.push(created.data.id);

      const duplicate = await request('/fattening/batches', 'POST', createBody, login.data.token);
      assert.equal(duplicate.status, 409);
      assert.match(duplicate.data.error, /cùng ngày tại chuồng này/);
      const missingInputs = await request('/fattening/batches', 'POST', {
        farm_id: ids.farm, batch_code: 'manual-code',
      }, login.data.token);
      assert.equal(missingInputs.status, 400);
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (ids.batches.length) await db.prepare('DELETE FROM fattening_batches WHERE id = ANY(?)').run(ids.batches);
      if (ids.barn) await db.prepare('DELETE FROM barns WHERE id = ?').run(ids.barn);
      if (ids.farm) await db.prepare('DELETE FROM farms WHERE id = ?').run(ids.farm);
      if (ids.user) await db.prepare('DELETE FROM users WHERE id = ?').run(ids.user);
    }
  });
}
