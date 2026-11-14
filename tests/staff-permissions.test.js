const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const testUrl = process.env.ACCOUNT_TEST_DATABASE_URL;
if (!testUrl) {
  test('staff permissions require an isolated local database', { skip: true }, () => {});
} else {
  const parsed = new URL(testUrl);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55439' ||
      parsed.pathname !== '/account_permissions_test' || process.env.ALLOW_ACCOUNT_TEST_DB !== '1') {
    throw new Error('Staff permission tests require the explicitly authorized isolated local test database.');
  }
  process.env.DATABASE_URL = testUrl;
  process.env.PGSSL_DISABLE = '1';
  process.env.JWT_SECRET = 'TestOnlyAa19' + randomBytes(48).toString('base64url');
  process.env.NODE_ENV = 'test';
  const bcrypt = require('bcryptjs');
  const db = require('../db');
  const app = require('../server');

  test('staff permissions, transfer and session revocation', async () => {
    let server;
    try {
      await db.ready;
      const legacy = await db.prepare('SELECT can_care, can_manage_farm FROM users WHERE username = ?').get('legacy_staff');
      assert.deepEqual(legacy, { can_care: true, can_manage_farm: true });

      const password = 'TestPassword123!';
      await db.prepare(
        "INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, 'admin', 'approved')"
      ).run('permission_admin', bcrypt.hashSync(password, 4));
      const farm = await db.prepare("INSERT INTO farms (name) VALUES ('Second farm') RETURNING id").run();
      const farm2 = farm.lastInsertRowid;
      const sow1 = await db.prepare("INSERT INTO sows (farm_id, ma_so_nai) VALUES (1, 'TEST1') RETURNING id").run();
      const sow2 = await db.prepare("INSERT INTO sows (farm_id, ma_so_nai) VALUES (?, 'TEST2') RETURNING id").run(farm2);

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
      async function login(username) {
        const result = await request('/auth/login', 'POST', { username, password });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        return result.data.token;
      }

      const admin = await login('permission_admin');
      const created = await request('/users', 'POST', {
        username: 'permission_staff', password, role: 'staff', farm_id: 1,
        can_care: true, can_manage_farm: false,
      }, admin);
      assert.equal(created.status, 201, JSON.stringify(created.data));
      const staffId = created.data.id;
      let staff = await login('permission_staff');
      assert.equal((await request('/auth/me', 'GET', undefined, staff)).data.can_care, true);
      assert.equal((await request('/sows/' + sow1.lastInsertRowid + '/logs', 'POST', { status: 'Normal' }, staff)).status, 201);
      assert.equal((await request('/sows/' + sow1.lastInsertRowid, 'PUT', {}, staff)).status, 403);
      assert.equal((await request('/farms/1', 'PATCH', { name: 'No' }, staff)).status, 403);
      assert.equal((await request('/vaccinations/animals', 'POST', {}, staff)).status, 403);

      assert.equal((await request('/users/' + staffId, 'PATCH', {
        can_care: false, can_manage_farm: true,
      }, admin)).status, 200);
      assert.equal((await request('/auth/me', 'GET', undefined, staff)).status, 401);
      staff = await login('permission_staff');
      assert.equal((await request('/sows/' + sow1.lastInsertRowid + '/logs', 'GET', undefined, staff)).status, 403);
      assert.equal((await request('/care-logs/export', 'GET', undefined, staff)).status, 403);
      assert.equal((await request('/farms/1', 'PATCH', { name: 'Updated farm' }, staff)).status, 200);
      assert.equal((await request('/farms/' + farm2, 'PATCH', { name: 'Forbidden' }, staff)).status, 403);
      assert.equal((await request('/sows/' + sow2.lastInsertRowid, 'PUT', {}, staff)).status, 403);
      assert.equal((await request('/farms', 'POST', { name: 'No' }, staff)).status, 403);
      assert.equal((await request('/users/' + staffId, 'PATCH', { can_care: 'true' }, admin)).status, 400);
      assert.equal((await request('/users/' + staffId, 'PATCH', { farm_id: farm2, can_care: true }, admin)).status, 200);
      assert.equal((await request('/auth/me', 'GET', undefined, staff)).status, 401);
      staff = await login('permission_staff');
      assert.equal((await request('/sows/' + sow1.lastInsertRowid + '/logs', 'GET', undefined, staff)).status, 403);
      assert.equal((await request('/sows/' + sow2.lastInsertRowid + '/logs', 'POST', { status: 'Normal' }, staff)).status, 201);
      assert.equal((await request('/farms/1', 'PATCH', { name: 'No' }, staff)).status, 403);
      assert.equal((await request('/farms/' + farm2, 'PATCH', { name: 'New farm' }, staff)).status, 200);
      const users = await request('/users', 'GET', undefined, admin);
      const updated = users.data.find((user) => user.id === staffId);
      assert.equal(updated.farm_id, farm2);
      assert.equal(updated.can_care, true);
      assert.equal(updated.can_manage_farm, true);
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  });
}
