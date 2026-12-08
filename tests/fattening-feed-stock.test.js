const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const testUrl = process.env.FATTENING_ARCHIVE_TEST_DATABASE_URL;
if (!testUrl) {
  test('fattening feed stock requires an isolated local database', { skip: true }, () => {});
} else {
  const parsed = new URL(testUrl);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55439' ||
      parsed.pathname !== '/fattening_archive_test' || process.env.ALLOW_FATTENING_ARCHIVE_TEST_DB !== '1') {
    throw new Error('Fattening feed stock tests require the explicitly authorized isolated local test database.');
  }
  process.env.DATABASE_URL = testUrl;
  process.env.PGSSL_DISABLE = '1';
  process.env.JWT_SECRET = `TestOnlyAa19${randomBytes(48).toString('base64url')}`;
  process.env.NODE_ENV = 'test';

  const bcrypt = require('bcryptjs');
  const db = require('../db');
  const app = require('../server');

  test('farm feed receipts reconcile daily consumption across active and closed batches', async () => {
    const suffix = randomBytes(6).toString('hex');
    const password = 'FeedStockTestPassword123!';
    const userIds = [];
    let farmId;
    let batchIds = [];
    let server;
    try {
      await db.ready;
      const users = {};
      for (const [name, role] of [['staff', 'market_staff'], ['other', 'market_staff']]) {
        const username = `feed_stock_${name}_${suffix}`;
        const result = await db.prepare(
          'INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, ?, ?) RETURNING id'
        ).run(username, bcrypt.hashSync(password, 4), role, 'approved');
        users[name] = { id: result.lastInsertRowid, username };
        userIds.push(result.lastInsertRowid);
      }
      farmId = (await db.prepare(
        'INSERT INTO farms (name, market_staff_id) VALUES (?, ?) RETURNING id'
      ).run(`Feed stock farm ${suffix}`, users.staff.id)).lastInsertRowid;
      const barnIds = [];
      for (const code of ['FS1', 'FS2']) {
        barnIds.push((await db.prepare(
          'INSERT INTO barns (farm_id, code, name) VALUES (?, ?, ?) RETURNING id'
        ).run(farmId, `${code}-${suffix}`, code)).lastInsertRowid);
      }
      for (const [index, barnId] of barnIds.entries()) {
        batchIds.push((await db.prepare(
          `INSERT INTO fattening_batches
             (farm_id, barn_id, batch_code, arrival_date, initial_count, status)
           VALUES (?, ?, ?, '2026-08-01', 100, 'active') RETURNING id`
        ).run(farmId, barnId, `FS-${index}-${suffix}`)).lastInsertRowid);
      }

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
      for (const user of Object.values(users)) {
        const login = await request('/auth/login', 'POST', { username: user.username, password });
        assert.equal(login.status, 200, JSON.stringify(login.data));
        user.token = login.data.token;
      }

      const stockPath = `/fattening/farms/${farmId}/feed-stock`;
      assert.equal((await request(stockPath, 'POST', {
        entry_date: '2026-08-11', bags: '100',
      }, users.other.token)).status, 403);
      const received = await request(stockPath, 'POST', {
        entry_date: '2026-08-11', bags: '100',
      }, users.staff.token);
      assert.equal(received.status, 201, JSON.stringify(received.data));
      assert.equal(received.data.bag_weight_kg, '25.000');

      for (const [batchId, bags] of [[batchIds[0], '20'], [batchIds[1], '30']]) {
        const result = await request(`/fattening/batches/${batchId}/feed`, 'POST', {
          from_date: '2026-08-11', to_date: '2026-08-11', bags, bag_weight_kg: '25',
        }, users.staff.token);
        assert.equal(result.status, 201, JSON.stringify(result.data));
      }
      const rangeEntry = await request(`/fattening/batches/${batchIds[0]}/feed`, 'POST', {
        from_date: '2026-08-11', to_date: '2026-08-12', bags: '1', bag_weight_kg: '25',
      }, users.staff.token);
      assert.equal(rangeEntry.status, 400);
      await db.prepare("UPDATE fattening_batches SET status = 'closed' WHERE id = ?").run(batchIds[1]);

      let detail = await request(`/fattening/batches/${batchIds[0]}`, 'GET', undefined, users.staff.token);
      assert.equal(detail.status, 200);
      assert.deepEqual(detail.data.feed_stock.daily_balances['2026-08-11'], { bags: '50.000', kg: '1250.000' });
      assert.deepEqual(detail.data.feed_stock.current, { bags: '50.000', kg: '1250.000' });

      const changed = await request(`/fattening/feed-receipts/${received.data.id}`, 'PATCH', {
        expected_version: received.data.version, bags: '110',
      }, users.staff.token);
      assert.equal(changed.status, 200, JSON.stringify(changed.data));
      assert.equal(changed.data.version, received.data.version + 1);
      const stale = await request(`/fattening/feed-receipts/${received.data.id}`, 'PATCH', {
        expected_version: received.data.version, bags: '120',
      }, users.staff.token);
      assert.equal(stale.status, 409);

      const cancelled = await request(`/fattening/feed-receipts/${received.data.id}/cancel`, 'POST', {
        expected_version: changed.data.version, reason: 'Nhập nhầm',
      }, users.staff.token);
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
      detail = await request(`/fattening/batches/${batchIds[0]}`, 'GET', undefined, users.staff.token);
      assert.deepEqual(detail.data.feed_stock.current, { bags: '-50.000', kg: '-1250.000' });
      assert.equal(detail.data.feed_stock.receipts[0].status, 'cancelled');
      assert.equal(detail.data.feed_stock.receipts[0].cancellation_reason, 'Nhập nhầm');

      const audit = await db.prepare(
        "SELECT COUNT(*)::int AS count FROM audit_logs WHERE entity_type = 'fattening_feed_receipt' AND entity_id = ? AND actor_id = ?"
      ).get(received.data.id, users.staff.id);
      assert.equal(audit.count, 3);
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (farmId) {
        await db.prepare('DELETE FROM fattening_feed_receipts WHERE farm_id = ?').run(farmId);
        await db.prepare('DELETE FROM fattening_feed_records WHERE batch_id = ANY(?::int[])').run(batchIds);
        await db.prepare('DELETE FROM fattening_batches WHERE farm_id = ?').run(farmId);
        await db.prepare('DELETE FROM barns WHERE farm_id = ?').run(farmId);
        await db.prepare('DELETE FROM farms WHERE id = ?').run(farmId);
      }
      for (const id of userIds) await db.prepare('DELETE FROM users WHERE id = ?').run(id);
    }
  });
}
