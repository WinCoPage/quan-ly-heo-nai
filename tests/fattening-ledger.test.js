const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const testUrl = process.env.FATTENING_ARCHIVE_TEST_DATABASE_URL;
if (!testUrl) {
  test('fattening ledger requires an isolated local database', { skip: true }, () => {});
} else {
  const parsed = new URL(testUrl);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55439' ||
      parsed.pathname !== '/fattening_archive_test' || process.env.ALLOW_FATTENING_ARCHIVE_TEST_DB !== '1') {
    throw new Error('Fattening ledger tests require the explicitly authorized isolated local test database.');
  }
  process.env.DATABASE_URL = testUrl;
  process.env.PGSSL_DISABLE = '1';
  process.env.JWT_SECRET = `TestOnlyAa19${randomBytes(48).toString('base64url')}`;
  process.env.NODE_ENV = 'test';

  const bcrypt = require('bcryptjs');
  const db = require('../db');
  const app = require('../server');

  test('ledger authorization, amounts, versions, archives, deletion and audit', async (t) => {
    const suffix = randomBytes(6).toString('hex');
    const trigger = `ledger_test_${suffix}`;
    const password = 'LedgerTestPassword123!';
    const passwordHash = bcrypt.hashSync(password, 4);
    const userIds = [];
    let farmId;
    let batchId;
    let server;
    let triggerCreated = false;
    let functionCreated = false;
    try {
      await db.ready;
      const users = {};
      for (const [name, role] of [
        ['admin', 'admin'], ['staff', 'market_staff'],
        ['other', 'market_staff'], ['viewer', 'viewer'],
      ]) {
        const username = `ledger_${name}_${suffix}`;
        const result = await db.prepare(
          'INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, ?, ?) RETURNING id'
        ).run(username, passwordHash, role, 'approved');
        users[name] = { id: result.lastInsertRowid, username };
        userIds.push(result.lastInsertRowid);
      }
      farmId = (await db.prepare(
        'INSERT INTO farms (name, market_staff_id) VALUES (?, ?) RETURNING id'
      ).run(`Ledger test farm ${suffix}`, users.staff.id)).lastInsertRowid;
      await db.prepare(
        "INSERT INTO farm_feature_permissions (user_id, farm_id, feature) VALUES (?, ?, 'fattening')"
      ).run(users.viewer.id, farmId);
      batchId = (await db.prepare(
        "INSERT INTO fattening_batches (farm_id, batch_code, status) VALUES (?, ?, 'active') RETURNING id"
      ).run(farmId, `LEDGER-${suffix}`)).lastInsertRowid;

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
      const path = `/fattening/farms/${farmId}/ledger`;
      const entry = { entry_date: '2026-01-02', type: 'income', amount: 1250000, description: 'Sale of manure' };
      const call = (path, method, body, who = 'staff') => request(path, method, body, users[who].token);
      const expectStatus = (response, status) => assert.equal(response.status, status, JSON.stringify(response.data));
      async function totals(income, expense, count) {
        const result = await call(path, 'GET');
        expectStatus(result, 200);
        assert.ok(Array.isArray(result.data.rows));
        assert.equal(result.data.rows.length, count);
        assert.equal(result.data.total_income, income);
        assert.equal(result.data.total_expense, expense);
        assert.equal(result.data.balance, income - expense);
        for (const value of [result.data.total_income, result.data.total_expense, result.data.balance,
          ...result.data.rows.map((row) => row.amount)]) {
          assert.equal(typeof value, 'number');
          assert.ok(Number.isSafeInteger(value));
        }
        return result.data;
      }

      await totals(0, 0, 0);
      const created = await call(path, 'POST', entry);
      expectStatus(created, 201);
      assert.equal(created.data.entry_date, entry.entry_date);
      assert.equal(created.data.amount, entry.amount);
      assert.equal(typeof created.data.amount, 'number');
      assert.equal(created.data.type, entry.type);
      assert.equal(created.data.description, entry.description);
      assert.equal(created.data.status, 'active');
      assert.equal(created.data.version, 1);
      assert.equal(created.data.farm_id, farmId);
      assert.equal(created.data.batch_id, null);
      const id = created.data.id;
      const itemPath = `/fattening/ledger/${id}`;
      const expense = await call(path, 'POST', { ...entry, type: 'expense', amount: 450000, description: 'Transport' });
      expectStatus(expense, 201);
      await totals(1250000, 450000, 2);

      await t.test('authorization applies to every operation, even a viewer with farm permission', async () => {
        expectStatus(await call(path, 'GET', undefined, 'admin'), 200);
        for (const who of ['viewer', 'other']) {
          expectStatus(await call(path, 'GET', undefined, who), 403);
        }
        for (const who of ['admin', 'viewer', 'other']) {
          expectStatus(await call(path, 'POST', entry, who), 403);
          expectStatus(await call(itemPath, 'PATCH', { expected_version: 1, amount: 2 }, who), 403);
          expectStatus(await call(`${itemPath}/cancel`, 'POST', { expected_version: 1, reason: 'Wrong' }, who), 403);
        }
        await totals(1250000, 450000, 2);
      });

      await t.test('rejects invalid input and stale or missing versions without changing data', async () => {
        for (const amount of [0, -1, 1.5, '1,000', '1.0', '', null, {}, 9007199254740992]) {
          expectStatus(await call(path, 'POST', { ...entry, amount }), 400);
        }
        for (const invalid of [
          { type: 'other' }, { type: '' }, { entry_date: '2026-02-30' }, { entry_date: '' },
          { description: '' }, { description: ' '.repeat(3) }, { description: 'x'.repeat(1001) },
        ]) {
          expectStatus(await call(path, 'POST', { ...entry, ...invalid }), 400);
        }
        expectStatus(await call(itemPath, 'PATCH', { amount: 3 }), 409);
        expectStatus(await call(itemPath, 'PATCH', { expected_version: 9, amount: 3 }), 409);
        expectStatus(await call(itemPath, 'PATCH', { expected_version: 1, amount: 0 }), 400);
        expectStatus(await call(itemPath, 'PATCH', { expected_version: 1, type: 'invalid' }), 400);
        expectStatus(await call(itemPath, 'PATCH', { expected_version: 1, entry_date: '2026-02-30' }), 400);
        expectStatus(await call(itemPath, 'PATCH', { expected_version: 1, description: '' }), 400);
        expectStatus(await call(`${itemPath}/cancel`, 'POST', { reason: 'Wrong' }), 409);
        expectStatus(await call(`${itemPath}/cancel`, 'POST', { expected_version: 9, reason: 'Wrong' }), 409);
        expectStatus(await call(`${itemPath}/cancel`, 'POST', { expected_version: 1, reason: ' ' }), 400);
        // The rejected insertion must roll back when a total would exceed the safe integer range.
        expectStatus(await call(path, 'POST', { ...entry, amount: Number.MAX_SAFE_INTEGER }), 409);
        const state = await totals(1250000, 450000, 2);
        assert.equal(state.rows.find((row) => row.id === id).version, 1);
      });

      await t.test('edit and cancel update totals and retain audit history', async () => {
        const edited = await call(itemPath, 'PATCH', {
          expected_version: 1, entry_date: '2026-01-04', type: 'expense', amount: 250000, description: 'Corrected',
        });
        expectStatus(edited, 200);
        assert.equal(edited.data.version, 2);
        assert.equal(edited.data.entry_date, '2026-01-04');
        assert.equal(edited.data.type, 'expense');
        assert.equal(edited.data.amount, 250000);
        assert.equal(edited.data.description, 'Corrected');
        await totals(0, 700000, 2);
        expectStatus(await call(itemPath, 'PATCH', { expected_version: 1, amount: 1 }), 409);
        expectStatus(await call(`${itemPath}/cancel`, 'POST', { expected_version: 1, reason: 'Wrong' }), 409);
        const cancelled = await call(`${itemPath}/cancel`, 'POST', { expected_version: 2, reason: 'Duplicate' });
        expectStatus(cancelled, 200);
        assert.equal(cancelled.data.version, 3);
        assert.equal(cancelled.data.status, 'cancelled');
        assert.equal(cancelled.data.cancellation_reason, 'Duplicate');
        const state = await totals(0, 450000, 2);
        assert.equal(state.rows.find((row) => row.id === id).status, 'cancelled');
        expectStatus(await call(itemPath, 'PATCH', { expected_version: 3, amount: 1 }), 409);
        expectStatus(await call(`${itemPath}/cancel`, 'POST', { expected_version: 3, reason: 'Again' }), 409);
        const audit = await db.prepare(
          "SELECT action, actor_id, before_snapshot, after_snapshot FROM audit_logs WHERE entity_type = 'fattening_ledger_entry' AND entity_id = ? ORDER BY id"
        ).all(id);
        assert.deepEqual(audit.map((row) => row.action), ['create', 'update', 'cancel']);
        assert.ok(audit.every((row) => row.actor_id === users.staff.id));
        assert.equal(JSON.parse(audit[1].before_snapshot).type, 'income');
        assert.equal(JSON.parse(audit[1].after_snapshot).type, 'expense');
        assert.equal(JSON.parse(audit[2].before_snapshot).status, 'active');
        assert.equal(JSON.parse(audit[2].after_snapshot).cancellation_reason, 'Duplicate');
      });

      await t.test('ledger is independent of batch state but read-only when its farm is archived', async () => {
        await db.prepare("UPDATE fattening_batches SET status = 'closed' WHERE id = ?").run(batchId);
        const closed = await call(path, 'POST', { ...entry, amount: 90000 });
        expectStatus(closed, 201);
        const closedPath = `/fattening/ledger/${closed.data.id}`;
        expectStatus(await call(closedPath, 'PATCH', { expected_version: 1, amount: 100000 }), 200);
        expectStatus(await call(`${closedPath}/cancel`, 'POST', { expected_version: 2, reason: 'Correction' }), 200);
        const activePath = `/fattening/ledger/${expense.data.id}`;
        expectStatus(await call(`/fattening/batches/${batchId}/archive`, 'POST', {}, 'admin'), 200);
        expectStatus(await call(path, 'GET'), 200);
        expectStatus(await call(path, 'GET', undefined, 'admin'), 200);
        const batchArchivedEntry = await call(path, 'POST', { ...entry, type: 'income', amount: 50000 });
        expectStatus(batchArchivedEntry, 201);
        expectStatus(await call(`/fattening/batches/${batchId}/restore`, 'POST', {}, 'admin'), 200);

        expectStatus(await call(`/farms/${farmId}/archive`, 'POST', {}, 'admin'), 200);
        expectStatus(await call(path, 'GET'), 200);
        expectStatus(await call(path, 'GET', undefined, 'admin'), 200);
        expectStatus(await call(path, 'POST', entry), 409);
        expectStatus(await call(activePath, 'PATCH', { expected_version: 1, amount: 1 }), 409);
        expectStatus(await call(`${activePath}/cancel`, 'POST', { expected_version: 1, reason: 'Wrong' }), 409);
        expectStatus(await call(`/farms/${farmId}/restore`, 'POST', {}, 'admin'), 200);
        await totals(50000, 450000, 4);
      });

      await t.test('batch deletion rolls back on audit failure, then preserves farm ledger and audit', async () => {
        await db.prepare('UPDATE fattening_ledger_entries SET batch_id = ? WHERE farm_id = ?').run(batchId, farmId);
        const current = await db.prepare('SELECT version FROM fattening_batches WHERE id = ?').get(batchId);
        const deletePath = `/fattening/batches/${batchId}`;
        expectStatus(await call(deletePath, 'DELETE', { expected_version: current.version }, 'admin'), 403);
        expectStatus(await call(deletePath, 'DELETE', { expected_version: current.version }, 'other'), 403);
        expectStatus(await call(deletePath, 'DELETE', { expected_version: current.version - 1 }), 409);
        await totals(50000, 450000, 4);

        await db.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.entity_type = 'fattening_batch' AND NEW.entity_id = ${batchId}
               AND NEW.action = 'delete_permanently' THEN
              RAISE EXCEPTION 'intentional ledger deletion audit failure';
            END IF;
            RETURN NEW;
          END $$`);
        functionCreated = true;
        await db.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
        triggerCreated = true;
        expectStatus(await call(deletePath, 'DELETE', { expected_version: current.version }), 500);
        assert.ok(await db.prepare('SELECT id FROM fattening_batches WHERE id = ?').get(batchId));
        assert.equal((await db.prepare('SELECT COUNT(*)::int AS count FROM fattening_ledger_entries WHERE batch_id = ?').get(batchId)).count, 4);
        await totals(50000, 450000, 4);
        await db.query(`DROP TRIGGER ${trigger} ON audit_logs`);
        triggerCreated = false;
        await db.query(`DROP FUNCTION ${trigger}()`);
        functionCreated = false;

        const deletedBatch = await call(deletePath, 'DELETE', { expected_version: current.version });
        expectStatus(deletedBatch, 200);
        assert.match(deletedBatch.data.message, /bảng kê thu chi theo trại được giữ nguyên/);
        assert.equal(await db.prepare('SELECT id FROM fattening_batches WHERE id = ?').get(batchId), undefined);
        const preserved = await db.prepare(
          'SELECT COUNT(*)::int AS count FROM fattening_ledger_entries WHERE farm_id = ?'
        ).get(farmId);
        assert.equal(preserved.count, 4);
        assert.equal((await db.prepare('SELECT COUNT(*)::int AS count FROM fattening_ledger_entries WHERE batch_id = ?').get(batchId)).count, 0);
        await totals(50000, 450000, 4);
        const deletion = await db.prepare(
          "SELECT actor_id, before_snapshot FROM audit_logs WHERE entity_type = 'fattening_batch' AND entity_id = ? AND action = 'delete_permanently'"
        ).get(batchId);
        assert.equal(deletion.actor_id, users.staff.id);
        assert.equal(JSON.parse(deletion.before_snapshot).deleted.ledger_entries, undefined);
        assert.equal(JSON.parse(deletion.before_snapshot).deleted.ledger_entries_preserved_at_farm, 4);
        assert.equal((await db.prepare(
          "SELECT COUNT(*)::int AS count FROM audit_logs WHERE entity_type = 'fattening_ledger_entry' AND entity_id = ?"
        ).get(id)).count, 3);
      });
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (triggerCreated) await db.query(`DROP TRIGGER IF EXISTS ${trigger} ON audit_logs`);
      if (functionCreated) await db.query(`DROP FUNCTION IF EXISTS ${trigger}()`);
      if (batchId) {
        await db.prepare('DELETE FROM fattening_ledger_entries WHERE farm_id = ?').run(farmId);
        await db.prepare('DELETE FROM fattening_batches WHERE id = ?').run(batchId);
      }
      if (userIds.length) {
        for (const id of userIds) await db.prepare('DELETE FROM audit_logs WHERE actor_id = ?').run(id);
      }
      if (farmId) await db.prepare('DELETE FROM farms WHERE id = ?').run(farmId);
      for (const id of userIds) await db.prepare('DELETE FROM users WHERE id = ?').run(id);
      await db.close();
    }
  });
}
