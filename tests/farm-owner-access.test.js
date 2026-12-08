const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const testUrl = process.env.FATTENING_ARCHIVE_TEST_DATABASE_URL;
if (!testUrl) {
  test('farm owner access requires an isolated local database', { skip: true }, () => {});
} else {
  const parsed = new URL(testUrl);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55439' ||
      parsed.pathname !== '/fattening_archive_test' || process.env.ALLOW_FATTENING_ARCHIVE_TEST_DB !== '1') {
    throw new Error('Farm owner tests require the explicitly authorized isolated local test database.');
  }
  process.env.DATABASE_URL = testUrl;
  process.env.PGSSL_DISABLE = '1';
  process.env.JWT_SECRET = `TestOnlyAa19${randomBytes(48).toString('base64url')}`;
  process.env.NODE_ENV = 'test';

  const bcrypt = require('bcryptjs');
  const db = require('../db');
  const app = require('../server');

  test('admin creates one owner account with read-only access to all farms on the owner profile', async () => {
    const suffix = randomBytes(6).toString('hex');
    const password = 'FarmOwnerTestPassword123!';
    const username = `owner_${suffix}`;
    const adminUsername = `admin_${suffix}`;
    const profileIds = [];
    const farmIds = [];
    const userIds = [];
    let server;
    try {
      await db.ready;
      const adminId = (await db.prepare(
        'INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, ?, ?) RETURNING id'
      ).run(adminUsername, bcrypt.hashSync(password, 4), 'admin', 'approved')).lastInsertRowid;
      userIds.push(adminId);
      const ownerId = (await db.prepare(
        "INSERT INTO farm_owners (full_name, status) VALUES (?, 'active') RETURNING id"
      ).run(`Owner ${suffix}`)).lastInsertRowid;
      const otherOwnerId = (await db.prepare(
        "INSERT INTO farm_owners (full_name, status) VALUES (?, 'active') RETURNING id"
      ).run(`Other owner ${suffix}`)).lastInsertRowid;
      profileIds.push(ownerId, otherOwnerId);
      for (const [name, profileId] of [
        ['north', ownerId], ['south', ownerId], ['outside', otherOwnerId],
      ]) {
        const farmId = (await db.prepare(
          'INSERT INTO farms (name, address, owner_id) VALUES (?, ?, ?) RETURNING id'
        ).run(`${name} ${suffix}`, `${name} address`, profileId)).lastInsertRowid;
        farmIds.push(farmId);
        await db.prepare(
          "INSERT INTO fattening_batches (farm_id, batch_code, status) VALUES (?, ?, 'active')"
        ).run(farmId, `${name}-${suffix}`);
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
      const adminLogin = await request('/auth/login', 'POST', { username: adminUsername, password });
      assert.equal(adminLogin.status, 200, JSON.stringify(adminLogin.data));
      const create = await request('/users', 'POST', {
        username, password, role: 'farm_owner', farm_owner_id: ownerId,
      }, adminLogin.data.token);
      assert.equal(create.status, 201, JSON.stringify(create.data));
      userIds.push(create.data.id);
      assert.equal((await request('/users', 'POST', {
        username: `duplicate_${suffix}`, password, role: 'farm_owner', farm_owner_id: ownerId,
      }, adminLogin.data.token)).status, 409);

      const ownerLogin = await request('/auth/login', 'POST', { username, password });
      assert.equal(ownerLogin.status, 200, JSON.stringify(ownerLogin.data));
      assert.equal(ownerLogin.data.user.role, 'farm_owner');
      assert.equal(Number(ownerLogin.data.user.farm_owner_id), Number(ownerId));
      const token = ownerLogin.data.token;

      const farms = await request('/fattening/farms', 'GET', undefined, token);
      assert.equal(farms.status, 200);
      assert.deepEqual(farms.data.map((farm) => Number(farm.id)).sort(), farmIds.slice(0, 2).sort());
      const batches = await request('/fattening/batches?limit=500', 'GET', undefined, token);
      assert.equal(batches.status, 200);
      assert.equal(batches.data.total, 2);
      assert.deepEqual(batches.data.rows.map((batch) => batch.farm_name).sort(), [
        `north ${suffix}`, `south ${suffix}`,
      ].sort());

      const ownBatch = await db.prepare('SELECT id FROM fattening_batches WHERE farm_id = ?').get(farmIds[0]);
      const outsideBatch = await db.prepare('SELECT id FROM fattening_batches WHERE farm_id = ?').get(farmIds[2]);
      assert.equal((await request(`/fattening/batches/${ownBatch.id}/ledger`, 'GET', undefined, token)).status, 200);
      assert.equal((await request(`/fattening/batches/${outsideBatch.id}/ledger`, 'GET', undefined, token)).status, 403);
      assert.equal((await request('/fattening/batches', 'POST', {}, token)).status, 403);
      assert.equal((await request(`/fattening/batches/${ownBatch.id}/ledger`, 'POST', {}, token)).status, 403);
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (farmIds.length) await db.prepare('DELETE FROM farms WHERE id = ANY(?)').run(farmIds);
      if (profileIds.length) await db.prepare('DELETE FROM farm_owners WHERE id = ANY(?)').run(profileIds);
      if (userIds.length) await db.prepare('DELETE FROM users WHERE id = ANY(?)').run(userIds);
    }
  });
}
