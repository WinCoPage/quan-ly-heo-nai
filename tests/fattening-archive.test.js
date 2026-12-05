const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const testUrl = process.env.FATTENING_ARCHIVE_TEST_DATABASE_URL;
if (!testUrl) {
  test('fattening archive actions require an isolated local database', { skip: true }, () => {});
} else {
  const parsed = new URL(testUrl);
  if (parsed.hostname !== '127.0.0.1' || parsed.port !== '55439' ||
      parsed.pathname !== '/fattening_archive_test' || process.env.ALLOW_FATTENING_ARCHIVE_TEST_DB !== '1') {
    throw new Error('Fattening archive tests require the explicitly authorized isolated local test database.');
  }
  process.env.DATABASE_URL = testUrl;
  process.env.PGSSL_DISABLE = '1';
  process.env.JWT_SECRET = `TestOnlyAa19${randomBytes(48).toString('base64url')}`;
  process.env.NODE_ENV = 'test';
  const bcrypt = require('bcryptjs');
  const ExcelJS = require('exceljs');
  const db = require('../db');
  const app = require('../server');

  test('admin archive and restore preserve related farm and batch history', async () => {
    let server;
    try {
      await db.ready;
      const suffix = randomBytes(6).toString('hex');
      const password = 'ArchiveTestPassword123!';
      const adminName = `archive_admin_${suffix}`;
      const staffName = `archive_staff_${suffix}`;
      const passwordHash = bcrypt.hashSync(password, 4);
      const adminUser = await db.prepare(
        "INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, 'admin', 'approved') RETURNING id"
      ).run(adminName, passwordHash);
      const staffUser = await db.prepare(
        "INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, 'market_staff', 'approved') RETURNING id"
      ).run(staffName, passwordHash);
      const owner = await db.prepare(
        "INSERT INTO farm_owners (full_name, created_by) VALUES ('Archive test owner', ?) RETURNING id"
      ).run(adminUser.lastInsertRowid);
      const farm = await db.prepare(
        "INSERT INTO farms (name, owner_id, market_staff_id) VALUES ('Archive test farm', ?, ?) RETURNING id"
      ).run(owner.lastInsertRowid, staffUser.lastInsertRowid);
      const barn = await db.prepare(
        "INSERT INTO barns (farm_id, code, name) VALUES (?, ?, 'Archive test barn') RETURNING id"
      ).run(farm.lastInsertRowid, `TEST-${suffix}`);
      const batch = await db.prepare(
        `INSERT INTO fattening_batches
           (farm_id, barn_id, batch_code, arrival_date, initial_count, purchase_weight_kg, farm_weight_kg, status)
         VALUES (?, ?, ?, '2026-01-01', 5, 100, 90, 'active') RETURNING id`
      ).run(farm.lastInsertRowid, barn.lastInsertRowid, `TEST-${suffix}`);
      await db.prepare(
        "INSERT INTO fattening_mortalities (batch_id, death_date, pig_count) VALUES (?, '2026-01-02', 1)"
      ).run(batch.lastInsertRowid);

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

      const adminToken = await login(adminName);
      const staffToken = await login(staffName);
      const ownerId = owner.lastInsertRowid;
      const farmId = farm.lastInsertRowid;
      const barnId = barn.lastInsertRowid;
      const batchId = batch.lastInsertRowid;

      for (const [path, token] of [
        [`/fattening/owners/${ownerId}/archive`, staffToken],
        [`/fattening/barns/${barnId}/archive`, staffToken],
        [`/fattening/batches/${batchId}/archive`, staffToken],
        [`/farms/${farmId}/archive`, staffToken],
      ]) {
        assert.equal((await request(path, 'POST', {}, token)).status, 403);
      }

      assert.equal((await request(`/fattening/owners/${ownerId}/archive`, 'POST', {}, adminToken)).status, 200);
      assert.equal((await request(`/fattening/barns/${barnId}/archive`, 'POST', {}, adminToken)).status, 200);
      assert.equal((await request(`/fattening/barns/${barnId}`, 'PATCH', { status: 'active' }, staffToken)).status, 403);
      const ownerList = await request('/fattening/owners', 'GET', undefined, adminToken);
      const barnList = await request(`/fattening/farms/${farmId}/barns`, 'GET', undefined, adminToken);
      assert.equal(ownerList.data.some((row) => row.id === ownerId), false);
      assert.equal(barnList.data.some((row) => row.id === barnId), false);
      assert.equal((await request(`/fattening/batches/${batchId}/archive`, 'POST', {}, adminToken)).status, 200);
      const blocked = await request(`/fattening/batches/${batchId}/mortalities`, 'POST', {
        death_date: '2026-01-03', pig_count: 1,
      }, adminToken);
      assert.equal(blocked.status, 409);
      assert.match(blocked.data.error, /Lứa đã lưu trữ/);
      assert.equal((await request(`/farms/${farmId}/archive`, 'POST', {}, adminToken)).status, 200);

      const batchFilter = `batch_code=TEST-${suffix}`;
      const hidden = await request(`/fattening/batches?limit=100&${batchFilter}`, 'GET', undefined, adminToken);
      const visible = await request(`/fattening/batches?limit=100&include_archived=1&${batchFilter}`, 'GET', undefined, adminToken);
      assert.equal(hidden.data.rows.some((row) => row.id === batchId), false);
      assert.equal(visible.data.rows.some((row) => row.id === batchId), true);

      assert.equal((await request(`/fattening/owners/${ownerId}/restore`, 'POST', {}, adminToken)).status, 200);
      assert.equal((await request(`/fattening/barns/${barnId}/restore`, 'POST', {}, adminToken)).status, 200);
      assert.equal((await request(`/fattening/batches/${batchId}/restore`, 'POST', {}, adminToken)).status, 200);
      assert.equal((await request(`/farms/${farmId}/restore`, 'POST', {}, adminToken)).status, 200);

      const preserved = await db.prepare(
        `SELECT f.owner_id, b.barn_id, b.archived_at,
                (SELECT COUNT(*)::int FROM fattening_mortalities m WHERE m.batch_id = b.id) AS mortality_count
         FROM farms f JOIN fattening_batches b ON b.farm_id = f.id WHERE f.id = ? AND b.id = ?`
      ).get(farmId, batchId);
      assert.equal(Number(preserved.owner_id), ownerId);
      assert.equal(Number(preserved.barn_id), barnId);
      assert.equal(preserved.archived_at, null);
      assert.equal(preserved.mortality_count, 1);

      const noBarn = await db.prepare(
        `INSERT INTO fattening_batches
           (farm_id, batch_code, arrival_date, initial_count, purchase_weight_kg, farm_weight_kg, status)
         VALUES (?, ?, '2026-01-01', 5, 100, 90, 'active') RETURNING id`
      ).run(farmId, `NO-BARN-${suffix}`);
      await db.prepare(
        "INSERT INTO fattening_sales (batch_id, sale_date, pig_count, total_weight_kg) VALUES (?, '2026-01-03', 1, 25)"
      ).run(batchId);
      await db.prepare(
        "INSERT INTO fattening_feed_records (batch_id, from_date, to_date, bags, bag_weight_kg) VALUES (?, '2026-01-01', '2026-01-03', 1, 25)"
      ).run(batchId);

      async function assertReport(token, expectedCodes) {
        const filter = `farm_id=${farmId}`;
        const report = await request(`/fattening/report?${filter}`, 'GET', undefined, token);
        assert.equal(report.status, 200, JSON.stringify(report.data));
        assert.equal(report.data.total, expectedCodes.length);
        assert.deepEqual(report.data.rows.map((row) => row.batch_code).sort(), [...expectedCodes].sort());
        const response = await fetch(`${base}/fattening/report/export?${filter}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(response.status, 200);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
        const sheetCodes = (name, column) => {
          const sheet = workbook.getWorksheet(name);
          const codes = [];
          sheet.eachRow((row, number) => { if (number > 1) codes.push(row.getCell(column).value); });
          return codes.sort();
        };
        assert.deepEqual(sheetCodes('Tong hop lo', 4), [...expectedCodes].sort());
        const hasLinkedBatch = expectedCodes.includes(`TEST-${suffix}`);
        for (const sheet of ['Chi tiet ban', 'Chi tiet cam', 'Heo benh chet']) {
          assert.deepEqual(sheetCodes(sheet, 1), hasLinkedBatch ? [`TEST-${suffix}`] : []);
        }
      }

      const linkedCode = `TEST-${suffix}`;
      const noBarnCode = `NO-BARN-${suffix}`;
      for (const token of [adminToken, staffToken]) await assertReport(token, [linkedCode, noBarnCode]);
      assert.equal((await request(`/fattening/batches/${batchId}/archive`, 'POST', {}, adminToken)).status, 200);
      for (const token of [adminToken, staffToken]) await assertReport(token, [noBarnCode]);
      assert.equal((await request(`/fattening/batches/${batchId}/restore`, 'POST', {}, adminToken)).status, 200);
      await assertReport(adminToken, [linkedCode, noBarnCode]);
      assert.equal((await request(`/fattening/barns/${barnId}/archive`, 'POST', {}, adminToken)).status, 200);
      await assertReport(adminToken, [noBarnCode]);
      assert.equal((await request(`/fattening/barns/${barnId}/restore`, 'POST', {}, adminToken)).status, 200);
      await assertReport(adminToken, [linkedCode, noBarnCode]);
      assert.equal((await request(`/farms/${farmId}/archive`, 'POST', {}, adminToken)).status, 200);
      await assertReport(adminToken, []);
      assert.equal((await request(`/farms/${farmId}/restore`, 'POST', {}, adminToken)).status, 200);
      await assertReport(adminToken, [linkedCode, noBarnCode]);
      assert.equal((await db.prepare('SELECT COUNT(*)::int AS total FROM fattening_batches WHERE id IN (?, ?)').get(batchId, noBarn.lastInsertRowid)).total, 2);

      const sale = await db.prepare('SELECT * FROM fattening_sales WHERE batch_id = ?').get(batchId);
      assert.equal((await request(`/fattening/sales/${sale.id}/cancel`, 'POST', {
        reason: 'Nhập nhầm', expected_version: sale.version,
      }, staffToken)).status, 200);
      const afterCancel = await request(`/fattening/batches/${batchId}`, 'GET', undefined, staffToken);
      assert.equal(afterCancel.data.summary.sold_count, 0);
      assert.equal(afterCancel.data.summary.total_sold_weight_kg, '0.000');
      assert.equal(afterCancel.data.summary.remaining_count, 4);
      assert.equal(afterCancel.data.sales[0].status, 'cancelled');

      const otherFarm = await db.prepare("INSERT INTO farms (name) VALUES ('Other farm') RETURNING id").run();
      const otherBatch = await db.prepare(
        "INSERT INTO fattening_batches (farm_id, batch_code) VALUES (?, ?) RETURNING id"
      ).run(otherFarm.lastInsertRowid, `OTHER-${suffix}`);
      assert.equal((await request(`/fattening/batches/${otherBatch.lastInsertRowid}`, 'DELETE', { expected_version: 1 }, staffToken)).status, 403);
      assert.equal((await request(`/fattening/batches/${batchId}`, 'DELETE', { expected_version: afterCancel.data.version }, adminToken)).status, 403);
      assert.equal((await request(`/fattening/batches/${batchId}`, 'DELETE', { expected_version: 1 }, staffToken)).status, 409);
      assert.equal((await request(`/fattening/batches/${batchId}/archive`, 'POST', {}, adminToken)).status, 200);
      const archived = await db.prepare('SELECT version FROM fattening_batches WHERE id = ?').get(batchId);
      assert.equal((await request(`/fattening/batches/${batchId}`, 'DELETE', { expected_version: archived.version }, staffToken)).status, 409);
      assert.equal((await request(`/fattening/batches/${batchId}/restore`, 'POST', {}, adminToken)).status, 200);
      const current = await db.prepare('SELECT version FROM fattening_batches WHERE id = ?').get(batchId);
      await db.prepare("INSERT INTO fattening_reopen_logs (batch_id, reason) VALUES (?, 'test')").run(batchId);
      assert.equal((await request(`/fattening/batches/${batchId}`, 'DELETE', { expected_version: current.version }, staffToken)).status, 200);
      for (const table of ['fattening_batches', 'fattening_sales', 'fattening_feed_records', 'fattening_mortalities', 'fattening_reopen_logs']) {
        const key = table === 'fattening_batches' ? 'id' : 'batch_id';
        assert.equal((await db.prepare(`SELECT COUNT(*)::int AS total FROM ${table} WHERE ${key} = ?`).get(batchId)).total, 0);
      }
      const audit = await db.prepare("SELECT action, actor_id FROM audit_logs WHERE entity_type = 'fattening_batch' AND entity_id = ? AND action = 'delete_permanently'").get(batchId);
      assert.equal(audit.actor_id, staffUser.lastInsertRowid);
      await assertReport(adminToken, [noBarnCode]);

      const viewerName = `archive_viewer_${suffix}`;
      await db.prepare(
        "INSERT INTO users (username, password_hash, role, status) VALUES (?, ?, 'viewer', 'approved')"
      ).run(viewerName, passwordHash);
      const viewerToken = await login(viewerName);
      assert.equal((await request(`/fattening/batches/${noBarn.lastInsertRowid}`, 'DELETE', { expected_version: 1 }, viewerToken)).status, 403);
      await db.prepare("UPDATE fattening_batches SET status = 'closed' WHERE id = ?").run(noBarn.lastInsertRowid);
      assert.equal((await request(`/fattening/batches/${noBarn.lastInsertRowid}`, 'DELETE', { expected_version: 1 }, staffToken)).status, 200);
      const draft = await db.prepare(
        "INSERT INTO fattening_batches (farm_id, batch_code) VALUES (?, ?) RETURNING id"
      ).run(farmId, `DRAFT-${suffix}`);
      assert.equal((await request(`/fattening/batches/${draft.lastInsertRowid}`, 'DELETE', { expected_version: 1 }, staffToken)).status, 200);
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  });
}
