const express = require('express');
const ExcelJS = require('exceljs');
const db = require('../db');
const { authRequired, requireRole } = require('../middleware/auth');
const transactional = require('../middleware/transaction');
const asyncHandler = require('../utils/asyncHandler');
const { recordAudit } = require('../utils/audit');
const { positiveId } = require('../utils/validation');
const {
  isoDate,
  dateOnly,
  decimal,
  positiveInteger,
  requiredText,
  fatteningBatchCode,
  optionalText,
  scaled,
  calculateFeedStock,
  validateStockTimeline,
  summarizeBatch,
} = require('../utils/fattening');

const router = express.Router();
const ROLES = ['admin', 'market_staff', 'viewer', 'farm_owner'];
const MUTATORS = ['admin', 'market_staff'];
router.use(authRequired, requireRole(...ROLES));

function isAdmin(req) {
  return req.user.role === 'admin';
}

function invalid(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

async function visibleFarms(req, { activeOnly = true } = {}) {
  const statusFilter = activeOnly ? "AND f.status = 'active'" : '';
  if (isAdmin(req)) {
    return db.prepare(`SELECT f.* FROM farms f WHERE 1=1 ${statusFilter} ORDER BY f.name`).all();
  }
  if (req.user.role === 'market_staff') {
    return db.prepare(
      `SELECT f.* FROM farms f WHERE f.market_staff_id = ? ${statusFilter} ORDER BY f.name`
    ).all(req.user.id);
  }
  if (req.user.role === 'farm_owner') {
    if (!req.user.farm_owner_id) return [];
    return db.prepare(
      `SELECT f.* FROM farms f WHERE f.owner_id = ? ${statusFilter} ORDER BY f.name`
    ).all(req.user.farm_owner_id);
  }
  return db.prepare(
    `SELECT f.* FROM farms f JOIN farm_feature_permissions p ON p.farm_id = f.id
     WHERE p.user_id = ? AND p.feature = 'fattening' ${statusFilter} ORDER BY f.name`
  ).all(req.user.id);
}

async function requireFarm(req, farmId, { active = true } = {}) {
  const id = positiveId(farmId, 'Trại');
  const farms = await visibleFarms(req, { activeOnly: false });
  const farm = farms.find((item) => Number(item.id) === id);
  if (!farm) invalid('Không có quyền truy cập trại này', 403);
  if (active && farm.status !== 'active') invalid('Trại đã lưu trữ, không thể ghi nghiệp vụ mới', 409);
  return farm;
}

async function ownerAccessible(req, ownerId) {
  const owner = await db.prepare('SELECT * FROM farm_owners WHERE id = ?').get(ownerId);
  if (!owner) return null;
  if (isAdmin(req)) return owner;
  if (req.user.role !== 'market_staff') return null;
  const farms = await db.prepare('SELECT market_staff_id FROM farms WHERE owner_id = ?').all(ownerId);
  if (farms.some((farm) => farm.market_staff_id !== req.user.id)) return null;
  if (farms.length === 0 && owner.created_by !== req.user.id) return null;
  return owner;
}

async function requireBatch(req, batchId, { activeFarm = true, lock = false, allowArchived = false } = {}) {
  const suffix = lock ? ' FOR UPDATE OF b' : '';
  const batch = await db.prepare(
    `SELECT b.*, f.status AS farm_status, f.name AS farm_name, f.owner_id,
            o.full_name AS owner_name, f.market_staff_id, u.full_name AS market_staff_name
     FROM fattening_batches b JOIN farms f ON f.id = b.farm_id
     LEFT JOIN farm_owners o ON o.id = f.owner_id
     LEFT JOIN users u ON u.id = f.market_staff_id
     WHERE b.id = ?${suffix}`
  ).get(positiveId(batchId, 'Lứa'));
  if (!batch) invalid('Không tìm thấy lứa', 404);
  await requireFarm(req, batch.farm_id, { active: activeFarm });
  if (batch.archived_at && !allowArchived) invalid('Lứa đã lưu trữ, không thể ghi nghiệp vụ mới', 409);
  return batch;
}

async function transactionRows(batchId) {
  const [sales, feeds, mortalities] = await Promise.all([
    db.prepare('SELECT * FROM fattening_sales WHERE batch_id = ? ORDER BY sale_date, id').all(batchId),
    db.prepare('SELECT * FROM fattening_feed_records WHERE batch_id = ? ORDER BY from_date, id').all(batchId),
    db.prepare('SELECT * FROM fattening_mortalities WHERE batch_id = ? ORDER BY death_date, id').all(batchId),
  ]);
  return { sales, feeds, mortalities };
}

function todayVNDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function farmFeedStock(farmId) {
  const [receipts, consumptions] = await Promise.all([
    db.prepare(
      `SELECT r.*, r.entry_date::text AS entry_date,
              u.full_name AS creator_name, u.username AS creator_username
       FROM fattening_feed_receipts r LEFT JOIN users u ON u.id = r.created_by
       WHERE r.farm_id = ? ORDER BY r.entry_date DESC, r.id DESC`
    ).all(farmId),
    db.prepare(
      `SELECT fr.from_date::text AS from_date, fr.bags, fr.bag_weight_kg, fr.status
       FROM fattening_feed_records fr JOIN fattening_batches b ON b.id = fr.batch_id
       WHERE b.farm_id = ?`
    ).all(farmId),
  ]);
  return {
    ...calculateFeedStock(receipts, consumptions, todayVNDate()),
    receipts: receipts.map((receipt) => ({ ...receipt, bags: String(receipt.bags), bag_weight_kg: String(receipt.bag_weight_kg) })),
  };
}

async function batchDetails(batch, { includeFeedStock = false } = {}) {
  const { sales, feeds, mortalities } = await transactionRows(batch.id);
  const reopenLogs = await db.prepare(
    'SELECT reason, actor_name, created_at FROM fattening_reopen_logs WHERE batch_id = ? ORDER BY created_at DESC, id DESC'
  ).all(batch.id);
  const result = {
    ...batch,
    sales,
    feed_records: feeds,
    mortalities,
    reopen_logs: reopenLogs,
    summary: summarizeBatch(batch, sales, feeds, mortalities),
  };
  if (includeFeedStock) result.feed_stock = await farmFeedStock(batch.farm_id);
  return result;
}

async function assertVersion(table, id, expectedVersion, label, lock = false) {
  const row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?${lock ? ' FOR UPDATE' : ''}`).get(id);
  if (!row) invalid(`${label} không tồn tại`, 404);
  if (!Number.isInteger(Number(expectedVersion)) || Number(expectedVersion) !== row.version) {
    invalid(`${label} đã được người khác cập nhật. Tải lại dữ liệu trước khi sửa.`, 409);
  }
  return row;
}

function ledgerType(value) {
  if (!['income', 'expense'].includes(value)) invalid('Loại khoản thu chi không hợp lệ');
  return value;
}

function ledgerAmount(value) {
  if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value)) ||
      !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
    invalid('Số tiền phải là số nguyên dương bằng đồng, không dùng dấu phân tách');
  }
  return Number(value);
}

async function ledgerTotals(batchId) {
  const totals = await db.prepare(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE type = 'income'), 0) AS income,
            COALESCE(SUM(amount) FILTER (WHERE type = 'expense'), 0) AS expense
     FROM fattening_ledger_entries WHERE batch_id = ? AND status = 'active'`
  ).get(batchId);
  const income = Number(totals.income);
  const expense = Number(totals.expense);
  if (!Number.isSafeInteger(income) || !Number.isSafeInteger(expense)) {
    invalid('Tổng thu hoặc chi vượt giới hạn cho phép', 409);
  }
  return { total_income: income, total_expense: expense, balance: income - expense };
}

async function lockLedgerEntry(req, entryId) {
  const id = positiveId(entryId, 'Khoản thu chi');
  const entry = await db.prepare('SELECT batch_id FROM fattening_ledger_entries WHERE id = ?').get(id);
  if (!entry) invalid('Không tìm thấy khoản thu chi', 404);
  const batch = await requireBatch(req, entry.batch_id, { lock: true });
  const current = await db.prepare('SELECT *, entry_date::text AS entry_date FROM fattening_ledger_entries WHERE id = ? FOR UPDATE').get(id);
  if (!current) invalid('Không tìm thấy khoản thu chi', 404);
  if (!Number.isInteger(Number(req.body.expected_version)) || Number(req.body.expected_version) !== current.version) {
    invalid('Khoản thu chi đã được người khác cập nhật. Tải lại dữ liệu trước khi sửa.', 409);
  }
  if (current.status !== 'active') invalid('Khoản thu chi đã hủy', 409);
  return { id, batch, current };
}

function addBatchFilter(filters, params, column, value) {
  if (value !== undefined && value !== '') {
    params.push(value);
    filters.push(`${column} = $${params.length}`);
  }
}

async function batchReportRows(req, query = {}, page = null, { excludeArchived = false, activeReportOnly = false } = {}) {
  const farms = await visibleFarms(req, { activeOnly: false });
  const visibleIds = farms.map((farm) => Number(farm.id));
  if (!visibleIds.length) return { rows: [], total: 0 };
  if (query.farm_id && !visibleIds.includes(positiveId(query.farm_id, 'Trại'))) invalid('Không có quyền truy cập trại này', 403);
  const conditions = [`b.farm_id = ANY($1::int[])`];
  const params = [visibleIds];
  if (excludeArchived) conditions.push('b.archived_at IS NULL');
  if (activeReportOnly) {
    conditions.push('b.archived_at IS NULL', "f.status = 'active'",
      "(b.barn_id IS NULL OR EXISTS (SELECT 1 FROM barns report_barn WHERE report_barn.id = b.barn_id AND report_barn.status = 'active'))");
  }
  addBatchFilter(conditions, params, 'b.farm_id', query.farm_id ? positiveId(query.farm_id, 'Trại') : undefined);
  addBatchFilter(conditions, params, 'b.status', query.status);
  if (query.status && !['draft', 'active', 'closed'].includes(query.status)) invalid('Trạng thái lứa không hợp lệ');
  addBatchFilter(conditions, params, 'f.owner_id', query.owner_id ? positiveId(query.owner_id, 'Chủ trại') : undefined);
  addBatchFilter(conditions, params, 'f.market_staff_id', query.market_staff_id ? positiveId(query.market_staff_id, 'Nhân viên') : undefined);
  if (query.batch_code) {
    params.push(`%${String(query.batch_code).slice(0, 80)}%`);
    conditions.push(`b.batch_code ILIKE $${params.length}`);
  }
  const dateType = query.date_type || 'arrival';
  if (!['arrival', 'sale'].includes(dateType)) invalid('Kiểu lọc ngày không hợp lệ');
  if (query.from || query.to) {
    const from = query.from ? isoDate(query.from, 'Từ ngày') : null;
    const to = query.to ? isoDate(query.to, 'Đến ngày') : null;
    if (from && to && from > to) invalid('Khoảng ngày không hợp lệ');
    if (dateType === 'arrival') {
      if (from) { params.push(from); conditions.push(`b.arrival_date >= $${params.length}::date`); }
      if (to) { params.push(to); conditions.push(`b.arrival_date <= $${params.length}::date`); }
    } else {
      const range = [];
      if (from) { params.push(from); range.push(`s.sale_date >= $${params.length}::date`); }
      if (to) { params.push(to); range.push(`s.sale_date <= $${params.length}::date`); }
      conditions.push(`EXISTS (SELECT 1 FROM fattening_sales s WHERE s.batch_id = b.id AND s.status = 'active'${range.length ? ` AND ${range.join(' AND ')}` : ''})`);
    }
  }
  const whereSql = conditions.join(' AND ');
  const count = await db.prepare(
    `SELECT COUNT(*)::int AS total FROM fattening_batches b JOIN farms f ON f.id = b.farm_id WHERE ${whereSql}`
  ).get(...params);
  const dataParams = [...params];
  const pageSql = page ? (() => {
    dataParams.push(page.limit, page.offset);
    return ` LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`;
  })() : '';
  const rows = await db.prepare(
    `SELECT b.*, f.name AS farm_name, f.owner_id, o.full_name AS owner_name,
            bn.code AS barn_code, bn.name AS barn_name, bn.status AS barn_status,
            f.market_staff_id, u.full_name AS market_staff_name
     FROM fattening_batches b
     JOIN farms f ON f.id = b.farm_id
     LEFT JOIN barns bn ON bn.id = b.barn_id
     LEFT JOIN farm_owners o ON o.id = f.owner_id
     LEFT JOIN users u ON u.id = f.market_staff_id
     WHERE ${whereSql}
     ORDER BY b.arrival_date DESC NULLS LAST, b.id DESC${pageSql}`
  ).all(...dataParams);
  if (!rows.length) return { rows: [], total: count.total };
  const batchIds = rows.map((batch) => Number(batch.id));
  const [sales, feeds, mortalities] = await Promise.all([
    db.prepare('SELECT * FROM fattening_sales WHERE batch_id = ANY(?::int[]) ORDER BY batch_id, sale_date, id').all(batchIds),
    db.prepare('SELECT * FROM fattening_feed_records WHERE batch_id = ANY(?::int[]) ORDER BY batch_id, from_date, id').all(batchIds),
    db.prepare('SELECT * FROM fattening_mortalities WHERE batch_id = ANY(?::int[]) ORDER BY batch_id, death_date, id').all(batchIds),
  ]);
  const groupByBatch = (records) => {
    const groups = new Map();
    for (const record of records) {
      const key = Number(record.batch_id);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(record);
    }
    return groups;
  };
  const salesByBatch = groupByBatch(sales);
  const feedsByBatch = groupByBatch(feeds);
  const deathsByBatch = groupByBatch(mortalities);
  const result = [];
  for (const batch of rows) {
    const batchSales = salesByBatch.get(Number(batch.id)) || [];
    const batchFeeds = feedsByBatch.get(Number(batch.id)) || [];
    const batchMortalities = deathsByBatch.get(Number(batch.id)) || [];
    const summary = summarizeBatch(batch, batchSales, batchFeeds, batchMortalities);
    result.push({
      ...batch,
      sales: batchSales,
      feed_records: batchFeeds,
      mortalities: batchMortalities,
      summary,
      transport_loss_kg: summary.transport_loss_kg,
      transport_loss_percent: summary.transport_loss_percent,
      sold_count: summary.sold_count,
      dead_count: summary.dead_count,
      remaining_count: summary.remaining_count,
      first_sale_date: summary.first_sale_date,
      last_sale_date: summary.last_sale_date,
      total_sold_weight_kg: summary.total_sold_weight_kg,
      net_growth_kg: summary.net_growth_kg,
      feed_bags: summary.feed_bags,
      kg_per_bag: summary.kg_per_bag,
      metrics_status: summary.metrics_status,
      includes_mortality: summary.includes_mortality,
    });
  }
  return { rows: result, total: count.total };
}

async function assertTimeline(batch, eventDate, count, exclude = null) {
  const [sales, deaths] = await Promise.all([
    db.prepare("SELECT id, sale_date AS event_date, pig_count FROM fattening_sales WHERE batch_id = ? AND status = 'active'").all(batch.id),
    db.prepare("SELECT id, death_date AS event_date, pig_count FROM fattening_mortalities WHERE batch_id = ? AND status = 'active'").all(batch.id),
  ]);
  const events = [
    ...sales.filter((row) => !(exclude?.type === 'sale' && row.id === exclude.id)).map((row) => ({ date: dateOnly(row.event_date), count: Number(row.pig_count) })),
    ...deaths.filter((row) => !(exclude?.type === 'death' && row.id === exclude.id)).map((row) => ({ date: dateOnly(row.event_date), count: Number(row.pig_count) })),
  ];
  events.push({ date: eventDate, count });
  validateStockTimeline(batch.initial_count, events);
}

async function assertEditableBatch(req, batchId) {
  const batch = await requireBatch(req, batchId, { lock: true });
  if (batch.status !== 'active') invalid('Chỉ lứa đang nuôi mới được ghi nghiệp vụ', 409);
  return batch;
}

function setExcelColumns(sheet, columns) {
  sheet.columns = columns.map(([header, key, width, type]) => ({
    header, key, width,
    style: type === 'number' ? { numFmt: '#,##0.00' } : type === 'date' ? { numFmt: 'dd/mm/yyyy' } : undefined,
  }));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8622C' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: `${String.fromCharCode(64 + columns.length)}1` };
}

router.get('/farms', asyncHandler(async (req, res) => {
  res.json(await visibleFarms(req, { activeOnly: req.query.include_archived !== '1' || !isAdmin(req) }));
}));

router.get('/owners', asyncHandler(async (req, res) => {
  if (isAdmin(req)) {
    return res.json(await db.prepare(
      `SELECT id, full_name, phone, address, note, status, archived_at, created_at, updated_at
       FROM farm_owners ${req.query.include_archived === '1' ? '' : "WHERE status = 'active'"} ORDER BY status, full_name`
    ).all());
  }
  if (req.user.role !== 'market_staff') return res.json([]);
  const farms = await visibleFarms(req, { activeOnly: false });
  const ids = farms.map((farm) => Number(farm.owner_id)).filter(Boolean);
  res.json(await db.prepare(
    `SELECT o.id, o.full_name, o.phone, o.address, o.note, o.status, o.archived_at, o.created_at, o.updated_at
     FROM farm_owners o
     WHERE (o.id = ANY($1::int[]) OR o.created_by = $2)
       AND (o.status = 'active' OR o.id = ANY($1::int[]))
       AND NOT EXISTS (
         SELECT 1 FROM farms shared
         WHERE shared.owner_id = o.id AND shared.market_staff_id IS DISTINCT FROM $2
       )
     ORDER BY o.full_name`
  ).all(ids, req.user.id));
}));

router.post('/owners', requireRole(...MUTATORS), transactional(async (req, res) => {
  const { full_name, phone, address, note } = req.body || {};
  const ownerName = requiredText(full_name, 'Họ tên chủ trại', 120);
  const phoneValue = optionalText(phone, 'Số điện thoại', 30);
  if (phoneValue && !/^[0-9+ ()-]{6,30}$/.test(phoneValue)) invalid('Số điện thoại không hợp lệ');
  const info = await db.prepare(
    `INSERT INTO farm_owners (full_name, phone, address, note, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`
  ).run(ownerName, phoneValue, optionalText(address, 'Địa chỉ', 500), optionalText(note, 'Ghi chú', 2000), req.user.id, req.user.id);
  const owner = await db.prepare('SELECT * FROM farm_owners WHERE id = ?').get(info.lastInsertRowid);
  await recordAudit(db, req.user, 'farm_owner', owner.id, 'create', null, owner);
  res.status(201).json(owner);
}));

router.patch('/owners/:id', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Chủ trại');
  const previous = await ownerAccessible(req, id);
  if (!previous) invalid('Không tìm thấy hoặc không có quyền sửa hồ sơ chủ trại', 404);
  if (previous.status === 'archived') invalid('Không thể sửa hồ sơ chủ trại đã lưu trữ', 409);
  if (!isAdmin(req)) {
    const linked = await db.prepare('SELECT market_staff_id FROM farms WHERE owner_id = ?').all(id);
    if (linked.some((farm) => farm.market_staff_id != null && farm.market_staff_id !== req.user.id)) {
      invalid('Hồ sơ chủ trại dùng chung với trại ngoài phạm vi; chỉ admin được sửa', 403);
    }
  }
  const fullName = req.body.full_name === undefined ? previous.full_name : requiredText(req.body.full_name, 'Họ tên chủ trại', 120);
  const phone = req.body.phone === undefined ? previous.phone : optionalText(req.body.phone, 'Số điện thoại', 30);
  if (phone && !/^[0-9+ ()-]{6,30}$/.test(phone)) invalid('Số điện thoại không hợp lệ');
  const address = req.body.address === undefined ? previous.address : optionalText(req.body.address, 'Địa chỉ', 500);
  const note = req.body.note === undefined ? previous.note : optionalText(req.body.note, 'Ghi chú', 2000);
  await db.prepare('UPDATE farm_owners SET full_name = ?, phone = ?, address = ?, note = ?, updated_by = ?, updated_at = now_utc_text() WHERE id = ?')
    .run(fullName, phone, address, note, req.user.id, id);
  const updated = await db.prepare('SELECT * FROM farm_owners WHERE id = ?').get(id);
  await recordAudit(db, req.user, 'farm_owner', id, 'update', previous, updated);
  res.json(updated);
}));

router.post('/owners/:id/archive', requireRole('admin'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Chủ trại');
  const owner = await db.prepare('SELECT * FROM farm_owners WHERE id = ? FOR UPDATE').get(id);
  if (!owner) invalid('Không tìm thấy hồ sơ chủ trại', 404);
  if (owner.status === 'archived') invalid('Hồ sơ chủ trại đã được lưu trữ', 409);
  const updated = await db.prepare(
    `UPDATE farm_owners SET status = 'archived', archived_at = now_utc_text(), archived_by = ?,
       updated_by = ?, updated_at = now_utc_text() WHERE id = ? RETURNING *`
  ).run(req.user.id, req.user.id, id);
  await recordAudit(db, req.user, 'farm_owner', id, 'archive', owner, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.post('/owners/:id/restore', requireRole('admin'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Chủ trại');
  const owner = await db.prepare('SELECT * FROM farm_owners WHERE id = ? FOR UPDATE').get(id);
  if (!owner) invalid('Không tìm thấy hồ sơ chủ trại', 404);
  if (owner.status !== 'archived') invalid('Hồ sơ chủ trại đang hoạt động', 409);
  const updated = await db.prepare(
    `UPDATE farm_owners SET status = 'active', archived_at = NULL, archived_by = NULL,
       updated_by = ?, updated_at = now_utc_text() WHERE id = ? RETURNING *`
  ).run(req.user.id, id);
  await recordAudit(db, req.user, 'farm_owner', id, 'restore', owner, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.post('/farms', requireRole(...MUTATORS), transactional(async (req, res) => {
  const name = requiredText(req.body.name, 'Tên trại', 120);
  const address = optionalText(req.body.address, 'Địa chỉ trại', 500);
  let ownerId = null;
  if (req.body.owner_id) {
    ownerId = positiveId(req.body.owner_id, 'Chủ trại');
    if (!await ownerAccessible(req, ownerId)) invalid('Không có quyền sử dụng hồ sơ chủ trại này', 403);
    if ((await db.prepare("SELECT status FROM farm_owners WHERE id = ?").get(ownerId))?.status !== 'active') {
      invalid('Không thể gán hồ sơ chủ trại đã lưu trữ', 409);
    }
  }
  let marketStaffId = req.user.role === 'market_staff' ? req.user.id : null;
  if (isAdmin(req) && req.body.market_staff_id != null && req.body.market_staff_id !== '') {
    marketStaffId = positiveId(req.body.market_staff_id, 'Nhân viên thị trường');
    const staff = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'market_staff' AND status = 'approved'").get(marketStaffId);
    if (!staff) invalid('Nhân viên thị trường không tồn tại hoặc chưa được duyệt');
  }
  const info = await db.prepare(
    `INSERT INTO farms (name, address, owner_id, market_staff_id) VALUES (?, ?, ?, ?) RETURNING id`
  ).run(name, address, ownerId, marketStaffId);
  const farm = await db.prepare('SELECT * FROM farms WHERE id = ?').get(info.lastInsertRowid);
  await recordAudit(db, req.user, 'farm', farm.id, 'create', null, farm);
  res.status(201).json(farm);
}));

router.patch('/farms/:id', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Trại');
  const previous = await requireFarm(req, id);
  const name = req.body.name === undefined ? previous.name : requiredText(req.body.name, 'Tên trại', 120);
  const address = req.body.address === undefined ? previous.address : optionalText(req.body.address, 'Địa chỉ trại', 500);
  let ownerId = previous.owner_id;
  if (req.body.owner_id !== undefined) {
    ownerId = req.body.owner_id == null || req.body.owner_id === '' ? null : positiveId(req.body.owner_id, 'Chủ trại');
    if (ownerId && !await ownerAccessible(req, ownerId)) invalid('Không có quyền sử dụng hồ sơ chủ trại này', 403);
    if (ownerId && Number(ownerId) !== Number(previous.owner_id) &&
        (await db.prepare("SELECT status FROM farm_owners WHERE id = ?").get(ownerId))?.status !== 'active') {
      invalid('Không thể gán hồ sơ chủ trại đã lưu trữ', 409);
    }
  }
  let marketStaffId = previous.market_staff_id;
  if (req.body.market_staff_id !== undefined) {
    if (!isAdmin(req)) invalid('Chỉ admin được chuyển người phụ trách', 403);
    marketStaffId = req.body.market_staff_id == null || req.body.market_staff_id === '' ? null : positiveId(req.body.market_staff_id, 'Nhân viên thị trường');
    if (marketStaffId) {
      const staff = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'market_staff' AND status = 'approved'").get(marketStaffId);
      if (!staff) invalid('Nhân viên thị trường không tồn tại hoặc chưa được duyệt');
    }
  }
  await db.prepare('UPDATE farms SET name = ?, address = ?, owner_id = ?, market_staff_id = ? WHERE id = ?')
    .run(name, address, ownerId, marketStaffId, id);
  const updated = await db.prepare('SELECT * FROM farms WHERE id = ?').get(id);
  await recordAudit(db, req.user, 'farm', id, 'update', previous, updated);
  res.json(updated);
}));

async function lockActiveFarmForFeedStock(req, farmId) {
  const id = positiveId(farmId, 'Trại');
  await requireFarm(req, id, { active: false });
  const farm = await db.prepare('SELECT * FROM farms WHERE id = ? FOR UPDATE').get(id);
  if (!farm) invalid('Không tìm thấy trại', 404);
  if (farm.status !== 'active') invalid('Trại đã lưu trữ, không thể ghi nhập cám', 409);
  return farm;
}

async function lockFeedReceipt(req, receiptId) {
  const id = positiveId(receiptId, 'Phiếu nhập cám');
  const receipt = await db.prepare('SELECT * FROM fattening_feed_receipts WHERE id = ? FOR UPDATE').get(id);
  if (!receipt || receipt.status !== 'active') invalid('Không tìm thấy phiếu nhập cám còn hiệu lực', 404);
  await lockActiveFarmForFeedStock(req, receipt.farm_id);
  await assertVersion('fattening_feed_receipts', id, req.body.expected_version, 'Phiếu nhập cám');
  return { id, receipt };
}

function feedReceiptValues(body, previous = null) {
  const date = body.entry_date === undefined
    ? dateOnly(previous?.entry_date)
    : isoDate(body.entry_date, 'Ngày nhập cám');
  const bags = body.bags === undefined
    ? decimal(previous?.bags, 'Số bao cám')
    : decimal(body.bags, 'Số bao cám');
  const bagWeight = body.bag_weight_kg === undefined
    ? (previous?.bag_weight_kg == null ? '25' : decimal(previous.bag_weight_kg, 'Kg mỗi bao'))
    : body.bag_weight_kg === ''
      ? '25'
      : decimal(body.bag_weight_kg, 'Kg mỗi bao');
  const brand = body.brand === undefined
    ? (previous?.brand ?? null)
    : optionalText(body.brand, 'Thương hiệu', 120);
  const note = body.note === undefined
    ? (previous?.note ?? null)
    : optionalText(body.note, 'Ghi chú', 1000);
  return { date, bags, bagWeight, brand, note };
}

router.post('/farms/:farmId/feed-stock', requireRole(...MUTATORS), transactional(async (req, res) => {
  const farm = await lockActiveFarmForFeedStock(req, req.params.farmId);
  const { date, bags, bagWeight, brand, note } = feedReceiptValues(req.body);
  const inserted = await db.prepare(
    `INSERT INTO fattening_feed_receipts
       (farm_id, entry_date, bags, bag_weight_kg, brand, note, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`
  ).run(farm.id, date, bags, bagWeight, brand, note, req.user.id);
  const receipt = await db.prepare(
    'SELECT *, entry_date::text AS entry_date FROM fattening_feed_receipts WHERE id = ?'
  ).get(inserted.lastInsertRowid);
  await recordAudit(db, req.user, 'fattening_feed_receipt', receipt.id, 'create', null, receipt);
  res.status(201).json(receipt);
}));

router.patch('/feed-receipts/:id', requireRole(...MUTATORS), transactional(async (req, res) => {
  const { id, receipt } = await lockFeedReceipt(req, req.params.id);
  const { date, bags, bagWeight, brand, note } = feedReceiptValues(req.body, receipt);
  const updated = await db.prepare(
    `UPDATE fattening_feed_receipts
     SET entry_date = ?, bags = ?, bag_weight_kg = ?, brand = ?, note = ?,
         version = version + 1, updated_at = now_utc_text()
     WHERE id = ? RETURNING *`
  ).run(date, bags, bagWeight, brand, note, id);
  const current = { ...updated.rows[0], entry_date: dateOnly(updated.rows[0].entry_date) };
  await recordAudit(db, req.user, 'fattening_feed_receipt', id, 'update', receipt, current);
  res.json(current);
}));

router.post('/feed-receipts/:id/cancel', requireRole(...MUTATORS), transactional(async (req, res) => {
  const { id, receipt } = await lockFeedReceipt(req, req.params.id);
  const reason = requiredText(req.body.reason, 'Lý do hủy', 1000);
  const updated = await db.prepare(
    `UPDATE fattening_feed_receipts
     SET status = 'cancelled', cancellation_reason = ?, cancelled_by = ?, cancelled_at = now_utc_text(),
         version = version + 1, updated_at = now_utc_text()
     WHERE id = ? RETURNING *`
  ).run(reason, req.user.id, id);
  await recordAudit(db, req.user, 'fattening_feed_receipt', id, 'cancel', receipt, updated.rows[0]);
  res.json({ ...updated.rows[0], entry_date: dateOnly(updated.rows[0].entry_date) });
}));

router.get('/farms/:farmId/barns', asyncHandler(async (req, res) => {
  await requireFarm(req, req.params.farmId, { active: false });
  const includeArchived = isAdmin(req) && req.query.include_archived === '1';
  res.json(await db.prepare(`SELECT * FROM barns WHERE farm_id = ? ${includeArchived ? '' : "AND status = 'active'"} ORDER BY status, code`).all(req.params.farmId));
}));

router.post('/farms/:farmId/barns', requireRole(...MUTATORS), transactional(async (req, res) => {
  const farm = await requireFarm(req, req.params.farmId);
  const code = requiredText(req.body.code, 'Mã chuồng', 40);
  const name = requiredText(req.body.name, 'Tên chuồng', 120);
  const capacity = req.body.capacity == null || req.body.capacity === '' ? null : positiveInteger(req.body.capacity, 'Sức chứa');
  const info = await db.prepare(
    `INSERT INTO barns (farm_id, code, name, capacity, note, created_by)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`
  ).run(farm.id, code, name, capacity, optionalText(req.body.note, 'Ghi chú', 1000), req.user.id);
  const barn = await db.prepare('SELECT * FROM barns WHERE id = ?').get(info.lastInsertRowid);
  await recordAudit(db, req.user, 'barn', barn.id, 'create', null, barn);
  res.status(201).json(barn);
}));

router.patch('/barns/:id', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Chuồng');
  const barn = await db.prepare('SELECT * FROM barns WHERE id = ?').get(id);
  if (!barn) invalid('Không tìm thấy chuồng', 404);
  await requireFarm(req, barn.farm_id);
  const code = req.body.code === undefined ? barn.code : requiredText(req.body.code, 'Mã chuồng', 40);
  const name = req.body.name === undefined ? barn.name : requiredText(req.body.name, 'Tên chuồng', 120);
  const capacity = req.body.capacity === undefined ? barn.capacity : req.body.capacity == null || req.body.capacity === '' ? null : positiveInteger(req.body.capacity, 'Sức chứa');
  const note = req.body.note === undefined ? barn.note : optionalText(req.body.note, 'Ghi chú', 1000);
  const status = req.body.status === undefined ? barn.status : req.body.status;
  if (!['active', 'archived'].includes(status)) invalid('Trạng thái chuồng không hợp lệ');
  if (status !== barn.status && !isAdmin(req)) invalid('Chỉ admin được lưu trữ hoặc khôi phục chuồng', 403);
  if (barn.status === 'archived' && status === 'archived') invalid('Không thể sửa chuồng đã lưu trữ; hãy khôi phục trước', 409);
  const updated = status !== barn.status
    ? await db.prepare(
      `UPDATE barns SET code = ?, name = ?, capacity = ?, note = ?, status = ?,
         archived_at = CASE WHEN ? = 'archived' THEN now_utc_text() ELSE NULL END,
         archived_by = CASE WHEN ? = 'archived' THEN ? ELSE NULL END,
         updated_at = now_utc_text() WHERE id = ? RETURNING *`
    ).run(code, name, capacity, note, status, status, status, req.user.id, id)
    : await db.prepare(
      'UPDATE barns SET code = ?, name = ?, capacity = ?, note = ?, updated_at = now_utc_text() WHERE id = ? RETURNING *'
    ).run(code, name, capacity, note, id);
  await recordAudit(db, req.user, 'barn', id, status === barn.status ? 'update' : status === 'archived' ? 'archive' : 'restore', barn, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.post('/barns/:id/archive', requireRole('admin'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Chuồng');
  const barn = await db.prepare('SELECT * FROM barns WHERE id = ? FOR UPDATE').get(id);
  if (!barn) invalid('Không tìm thấy chuồng', 404);
  await requireFarm(req, barn.farm_id, { active: false });
  if (barn.status === 'archived') invalid('Chuồng đã được lưu trữ', 409);
  const updated = await db.prepare(
    `UPDATE barns SET status = 'archived', archived_at = now_utc_text(), archived_by = ?,
       updated_at = now_utc_text() WHERE id = ? RETURNING *`
  ).run(req.user.id, id);
  await recordAudit(db, req.user, 'barn', id, 'archive', barn, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.post('/barns/:id/restore', requireRole('admin'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Chuồng');
  const barn = await db.prepare('SELECT * FROM barns WHERE id = ? FOR UPDATE').get(id);
  if (!barn) invalid('Không tìm thấy chuồng', 404);
  await requireFarm(req, barn.farm_id, { active: false });
  if (barn.status !== 'archived') invalid('Chuồng đang hoạt động', 409);
  const updated = await db.prepare(
    `UPDATE barns SET status = 'active', archived_at = NULL, archived_by = NULL,
       updated_at = now_utc_text() WHERE id = ? RETURNING *`
  ).run(id);
  await recordAudit(db, req.user, 'barn', id, 'restore', barn, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.get('/batches', asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 500);
  const offset = Math.max(Number.parseInt(req.query.offset, 10) || 0, 0);
  const includeArchived = isAdmin(req) && req.query.include_archived === '1';
  const result = await batchReportRows(req, req.query, { limit, offset }, { excludeArchived: !includeArchived });
  res.json({ ...result, limit, offset });
}));

router.post('/batches', requireRole(...MUTATORS), transactional(async (req, res) => {
  const farm = await requireFarm(req, req.body.farm_id);
  const barnId = positiveId(req.body.barn_id, 'Chuồng');
  const arrivalDate = isoDate(req.body.arrival_date, 'Ngày nhập');
  const lockedFarm = await db.prepare('SELECT id, status FROM farms WHERE id = ? FOR UPDATE').get(farm.id);
  if (!lockedFarm || lockedFarm.status !== 'active') invalid('Trại đã lưu trữ, không thể tạo lứa mới', 409);
  const barn = await db.prepare(
    "SELECT id, code, name FROM barns WHERE id = ? AND farm_id = ? AND status = 'active'"
  ).get(barnId, farm.id);
  if (!barn) invalid('Chuồng không tồn tại hoặc không thuộc trại này');
  const duplicate = await db.prepare(
    'SELECT id FROM fattening_batches WHERE farm_id = ? AND barn_id = ? AND arrival_date = ?::date'
  ).get(farm.id, barnId, arrivalDate);
  if (duplicate) invalid('Đã có lứa nhập cùng ngày tại chuồng này', 409);
  const code = fatteningBatchCode(arrivalDate, barn.code, barn.name);
  const duplicateCode = await db.prepare(
    'SELECT id FROM fattening_batches WHERE farm_id = ? AND batch_code = ?'
  ).get(farm.id, code);
  if (duplicateCode) invalid('Mã lứa tự động đã được sử dụng tại trại này', 409);
  const info = await db.prepare(
    `INSERT INTO fattening_batches (farm_id, barn_id, batch_code, arrival_date, initial_count,
       purchase_weight_kg, farm_weight_kg, note, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).run(
    farm.id, barnId, code,
    arrivalDate,
    req.body.initial_count == null || req.body.initial_count === '' ? null : positiveInteger(req.body.initial_count, 'Số con nhập'),
    req.body.purchase_weight_kg == null || req.body.purchase_weight_kg === '' ? null : decimal(req.body.purchase_weight_kg, 'Tổng kg tại chỗ mua'),
    req.body.farm_weight_kg == null || req.body.farm_weight_kg === '' ? null : decimal(req.body.farm_weight_kg, 'Tổng kg tại trại'),
    optionalText(req.body.note, 'Ghi chú', 2000),
    req.user.id
  );
  const batch = await db.prepare('SELECT * FROM fattening_batches WHERE id = ?').get(info.lastInsertRowid);
  await recordAudit(db, req.user, 'fattening_batch', batch.id, 'create_draft', null, batch);
  res.status(201).json(await batchDetails(batch));
}));

router.get('/batches/:id', asyncHandler(async (req, res) => {
  const batch = await requireBatch(req, req.params.id, { activeFarm: false, allowArchived: true });
  res.json(await batchDetails(batch, { includeFeedStock: true }));
}));

router.get('/batches/:id/ledger', requireRole('admin', 'market_staff', 'farm_owner'), asyncHandler(async (req, res) => {
  const batch = await requireBatch(req, req.params.id, { activeFarm: false, allowArchived: true });
  const rows = await db.prepare(
    `SELECT l.*, l.entry_date::text AS entry_date, u.full_name AS creator_name, u.username AS creator_username
     FROM fattening_ledger_entries l LEFT JOIN users u ON u.id = l.created_by
     WHERE l.batch_id = ? ORDER BY l.entry_date DESC, l.id DESC`
  ).all(batch.id);
  let income = 0n;
  let expense = 0n;
  for (const row of rows) {
    if (row.status !== 'active') continue;
    if (row.type === 'income') income += BigInt(row.amount);
    else expense += BigInt(row.amount);
  }
  if (income > BigInt(Number.MAX_SAFE_INTEGER) || expense > BigInt(Number.MAX_SAFE_INTEGER)) {
    invalid('Tổng thu hoặc chi vượt giới hạn cho phép', 409);
  }
  res.json({ rows: rows.map((row) => ({ ...row, amount: Number(row.amount) })),
    total_income: Number(income), total_expense: Number(expense), balance: Number(income - expense) });
}));

router.post('/batches/:id/ledger', requireRole('market_staff'), transactional(async (req, res) => {
  const batch = await requireBatch(req, req.params.id, { lock: true });
  const info = await db.prepare(
    `INSERT INTO fattening_ledger_entries (batch_id, entry_date, type, amount, description, created_by)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING *, entry_date::text AS entry_date`
  ).run(batch.id, isoDate(req.body.entry_date, 'Ngày'), ledgerType(req.body.type),
    ledgerAmount(req.body.amount), requiredText(req.body.description, 'Nội dung', 1000), req.user.id);
  await ledgerTotals(batch.id);
  await db.prepare('UPDATE fattening_batches SET version = version + 1, updated_at = now_utc_text() WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_ledger_entry', info.rows[0].id, 'create', null, info.rows[0]);
  res.status(201).json({ ...info.rows[0], amount: Number(info.rows[0].amount) });
}));

router.patch('/ledger/:id', requireRole('market_staff'), transactional(async (req, res) => {
  const { id, batch, current } = await lockLedgerEntry(req, req.params.id);
  const date = req.body.entry_date === undefined ? dateOnly(current.entry_date) : isoDate(req.body.entry_date, 'Ngày');
  const type = req.body.type === undefined ? current.type : ledgerType(req.body.type);
  const amount = req.body.amount === undefined ? ledgerAmount(current.amount) : ledgerAmount(req.body.amount);
  const description = req.body.description === undefined ? current.description : requiredText(req.body.description, 'Nội dung', 1000);
  const updated = await db.prepare(
    `UPDATE fattening_ledger_entries SET entry_date = ?, type = ?, amount = ?, description = ?,
       version = version + 1, updated_at = now_utc_text() WHERE id = ? RETURNING *, entry_date::text AS entry_date`
  ).run(date, type, amount, description, id);
  await ledgerTotals(batch.id);
  await db.prepare('UPDATE fattening_batches SET version = version + 1, updated_at = now_utc_text() WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_ledger_entry', id, 'update', current, updated.rows[0]);
  res.json({ ...updated.rows[0], amount: Number(updated.rows[0].amount) });
}));

router.post('/ledger/:id/cancel', requireRole('market_staff'), transactional(async (req, res) => {
  const { id, batch, current } = await lockLedgerEntry(req, req.params.id);
  const reason = requiredText(req.body.reason, 'Lý do hủy', 1000);
  const updated = await db.prepare(
    `UPDATE fattening_ledger_entries SET status = 'cancelled', cancellation_reason = ?, cancelled_by = ?,
       cancelled_at = now_utc_text(), updated_at = now_utc_text(), version = version + 1
     WHERE id = ? RETURNING *, entry_date::text AS entry_date`
  ).run(reason, req.user.id, id);
  await db.prepare('UPDATE fattening_batches SET version = version + 1, updated_at = now_utc_text() WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_ledger_entry', id, 'cancel', current, updated.rows[0]);
  res.json({ ...updated.rows[0], amount: Number(updated.rows[0].amount) });
}));

router.delete('/batches/:id', requireRole('market_staff'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lứa');
  const batch = await requireBatch(req, id, { activeFarm: false, lock: true });
  await assertVersion('fattening_batches', id, req.body?.expected_version, 'Lứa');
  const deleted = {};
  for (const [table, key] of [
    ['fattening_sales', 'sales'],
    ['fattening_feed_records', 'feed_records'],
    ['fattening_mortalities', 'mortalities'],
    ['fattening_reopen_logs', 'reopen_logs'],
    ['fattening_ledger_entries', 'ledger_entries'],
  ]) {
    deleted[key] = (await db.prepare(`DELETE FROM ${table} WHERE batch_id = ?`).run(id)).changes;
  }
  await db.prepare('DELETE FROM fattening_batches WHERE id = ?').run(id);
  await recordAudit(db, req.user, 'fattening_batch', id, 'delete_permanently',
    { farm_id: batch.farm_id, batch_code: batch.batch_code, status: batch.status, deleted }, null);
  res.json({ message: 'Đã xóa vĩnh viễn lứa và dữ liệu liên quan' });
}));

router.post('/batches/:id/archive', requireRole('admin'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lứa');
  const batch = await requireBatch(req, id, { activeFarm: false, lock: true, allowArchived: true });
  if (batch.archived_at) invalid('Lứa đã được lưu trữ', 409);
  const updated = await db.prepare(
    `UPDATE fattening_batches SET archived_at = now_utc_text(), archived_by = ?,
       updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(req.user.id, id);
  await recordAudit(db, req.user, 'fattening_batch', id, 'archive', batch, updated.rows[0]);
  res.json(await batchDetails(updated.rows[0]));
}));

router.post('/batches/:id/restore', requireRole('admin'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lứa');
  const batch = await requireBatch(req, id, { activeFarm: false, lock: true, allowArchived: true });
  if (!batch.archived_at) invalid('Lứa đang hoạt động', 409);
  const updated = await db.prepare(
    `UPDATE fattening_batches SET archived_at = NULL, archived_by = NULL,
       updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(id);
  await recordAudit(db, req.user, 'fattening_batch', id, 'restore', batch, updated.rows[0]);
  res.json(await batchDetails(updated.rows[0]));
}));

router.patch('/batches/:id', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lứa');
  const batch = await requireBatch(req, id, { lock: true });
  const current = await assertVersion('fattening_batches', id, req.body.expected_version, 'Lứa', true);
  if (current.status !== 'draft') invalid('Chỉ được sửa thông tin lứa khi còn ở trạng thái nháp', 409);
  const barnId = req.body.barn_id === undefined ? current.barn_id : req.body.barn_id ? positiveId(req.body.barn_id, 'Chuồng') : null;
  if (barnId) {
    const barn = await db.prepare('SELECT id, status FROM barns WHERE id = ? AND farm_id = ?').get(barnId, current.farm_id);
    if (!barn || (barn.status !== 'active' && Number(barnId) !== Number(current.barn_id))) {
      invalid('Chuồng không tồn tại, đã lưu trữ hoặc không thuộc trại này');
    }
  }
  const fields = {
    batch_code: req.body.batch_code === undefined ? current.batch_code : requiredText(req.body.batch_code, 'Mã lứa', 80),
    barn_id: barnId,
    arrival_date: req.body.arrival_date === undefined ? current.arrival_date : req.body.arrival_date ? isoDate(req.body.arrival_date, 'Ngày nhập') : null,
    initial_count: req.body.initial_count === undefined ? current.initial_count : req.body.initial_count === '' || req.body.initial_count == null ? null : positiveInteger(req.body.initial_count, 'Số con nhập'),
    purchase_weight_kg: req.body.purchase_weight_kg === undefined ? current.purchase_weight_kg : req.body.purchase_weight_kg === '' || req.body.purchase_weight_kg == null ? null : decimal(req.body.purchase_weight_kg, 'Tổng kg tại chỗ mua'),
    farm_weight_kg: req.body.farm_weight_kg === undefined ? current.farm_weight_kg : req.body.farm_weight_kg === '' || req.body.farm_weight_kg == null ? null : decimal(req.body.farm_weight_kg, 'Tổng kg tại trại'),
    note: req.body.note === undefined ? current.note : optionalText(req.body.note, 'Ghi chú', 2000),
  };
  const updated = await db.prepare(
    `UPDATE fattening_batches SET batch_code = ?, barn_id = ?, arrival_date = ?, initial_count = ?,
       purchase_weight_kg = ?, farm_weight_kg = ?, note = ?, updated_at = now_utc_text(), version = version + 1
     WHERE id = ? RETURNING *`
  ).run(fields.batch_code, fields.barn_id, fields.arrival_date, fields.initial_count, fields.purchase_weight_kg, fields.farm_weight_kg, fields.note, id);
  await recordAudit(db, req.user, 'fattening_batch', id, 'update_draft', current, updated.rows[0]);
  res.json(await batchDetails(updated.rows[0]));
}));

router.post('/batches/:id/confirm', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lứa');
  const batch = await requireBatch(req, id, { lock: true });
  if (batch.status !== 'draft') invalid('Chỉ lứa nháp mới được xác nhận', 409);
  await assertVersion('fattening_batches', id, req.body.expected_version, 'Lứa');
  if (!dateOnly(batch.arrival_date) || !batch.initial_count || !batch.purchase_weight_kg || !batch.farm_weight_kg) {
    invalid('Cần nhập ngày, số con, tổng kg tại chỗ mua và tổng kg tại trại trước khi xác nhận');
  }
  if (scaled(batch.purchase_weight_kg) < scaled(batch.farm_weight_kg) && !batch.note) {
    invalid('Kg tại trại lớn hơn kg tại chỗ mua; cần ghi chú giải thích trước khi xác nhận');
  }
  const previous = { ...batch };
  const updated = await db.prepare(
    `UPDATE fattening_batches SET status = 'active', confirmed_by = ?, confirmed_at = now_utc_text(),
       updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(req.user.id, id);
  await recordAudit(db, req.user, 'fattening_batch', id, 'confirm', previous, updated.rows[0]);
  res.json(await batchDetails(updated.rows[0]));
}));

router.post('/batches/:id/close', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lứa');
  const batch = await requireBatch(req, id, { lock: true });
  if (batch.status !== 'active') invalid('Chỉ lứa đang nuôi mới được đóng', 409);
  await assertVersion('fattening_batches', id, req.body.expected_version, 'Lứa');
  const { sales, feeds, mortalities } = await transactionRows(id);
  const summary = summarizeBatch(batch, sales, feeds, mortalities);
  if (summary.remaining_count !== 0) invalid('Chỉ đóng lứa khi số con còn lại bằng 0');
  if (!batch.arrival_date || !batch.initial_count || !batch.purchase_weight_kg || !batch.farm_weight_kg) {
    invalid('Lứa thiếu dữ liệu bắt buộc, không thể đóng');
  }
  if (req.body.feed_confirmed !== true) invalid('Vui lòng xác nhận đã kiểm tra và ghi đủ lượng cám');
  const closeNote = optionalText(req.body.note, 'Ghi chú đóng lứa', 2000);
  if (Number(summary.feed_bags) === 0 && !closeNote) invalid('Chưa có dữ liệu cám; cần ghi chú giải thích trước khi đóng lứa');
  const updated = await db.prepare(
    `UPDATE fattening_batches SET status = 'closed', closed_by = ?, closed_at = now_utc_text(),
       closed_note = ?, updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(req.user.id, closeNote, id);
  await recordAudit(db, req.user, 'fattening_batch', id, 'close', batch, updated.rows[0]);
  res.json(await batchDetails(updated.rows[0]));
}));

router.post('/batches/:id/reopen', requireRole('admin'), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lứa');
  const batch = await requireBatch(req, id, { lock: true });
  if (batch.status !== 'closed') invalid('Chỉ lứa đã đóng mới được mở lại', 409);
  const reason = requiredText(req.body.reason, 'Lý do mở lại', 1000);
  const updated = await db.prepare(
    `UPDATE fattening_batches SET status = 'active', closed_by = NULL, closed_at = NULL,
       updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(id);
  await db.prepare(
    'INSERT INTO fattening_reopen_logs (batch_id, reason, actor_id, actor_name) VALUES (?, ?, ?, ?)'
  ).run(id, reason, req.user.id, req.user.full_name || req.user.username);
  await recordAudit(db, req.user, 'fattening_batch', id, 'reopen', batch, { ...updated.rows[0], reason });
  res.json(await batchDetails(updated.rows[0]));
}));

router.post('/batches/:id/sales', requireRole(...MUTATORS), transactional(async (req, res) => {
  const batch = await requireBatch(req, req.params.id, { lock: true });
  if (batch.status !== 'active') invalid('Chỉ lứa đang nuôi mới được ghi bán', 409);
  const date = isoDate(req.body.sale_date, 'Ngày bán');
  if (date < dateOnly(batch.arrival_date)) invalid('Ngày bán không được trước ngày nhập');
  const count = positiveInteger(req.body.pig_count, 'Số con bán');
  const weight = decimal(req.body.total_weight_kg, 'Tổng trọng lượng bán');
  await assertTimeline(batch, date, count);
  const info = await db.prepare(
    `INSERT INTO fattening_sales (batch_id, sale_date, pig_count, total_weight_kg, note, created_by)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`
  ).run(batch.id, date, count, weight, optionalText(req.body.note, 'Ghi chú', 1000), req.user.id);
  const sale = await db.prepare('SELECT * FROM fattening_sales WHERE id = ?').get(info.lastInsertRowid);
  await db.prepare('UPDATE fattening_batches SET updated_at = now_utc_text(), version = version + 1 WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_sale', sale.id, 'create', null, sale);
  res.status(201).json(sale);
}));

router.patch('/sales/:id', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Đợt bán');
  const sale = await db.prepare('SELECT * FROM fattening_sales WHERE id = ? FOR UPDATE').get(id);
  if (!sale || sale.status !== 'active') invalid('Không tìm thấy đợt bán còn hiệu lực', 404);
  const batch = await assertEditableBatch(req, sale.batch_id);
  await assertVersion('fattening_sales', id, req.body.expected_version, 'Đợt bán');
  const date = req.body.sale_date === undefined ? dateOnly(sale.sale_date) : isoDate(req.body.sale_date, 'Ngày bán');
  if (date < dateOnly(batch.arrival_date)) invalid('Ngày bán không được trước ngày nhập');
  const count = req.body.pig_count === undefined ? sale.pig_count : positiveInteger(req.body.pig_count, 'Số con bán');
  await assertTimeline(batch, date, count, { type: 'sale', id });
  const updated = await db.prepare(
    `UPDATE fattening_sales SET sale_date = ?, pig_count = ?, total_weight_kg = ?, note = ?,
       updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(date, count,
    req.body.total_weight_kg === undefined ? sale.total_weight_kg : decimal(req.body.total_weight_kg, 'Tổng trọng lượng bán'),
    req.body.note === undefined ? sale.note : optionalText(req.body.note, 'Ghi chú', 1000), id);
  await db.prepare('UPDATE fattening_batches SET updated_at = now_utc_text(), version = version + 1 WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_sale', id, 'update', sale, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.post('/sales/:id/cancel', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Đợt bán');
  const sale = await db.prepare('SELECT * FROM fattening_sales WHERE id = ? FOR UPDATE').get(id);
  if (!sale || sale.status !== 'active') invalid('Không tìm thấy đợt bán còn hiệu lực', 404);
  const batch = await assertEditableBatch(req, sale.batch_id);
  await assertVersion('fattening_sales', id, req.body.expected_version, 'Đợt bán');
  const reason = requiredText(req.body.reason, 'Lý do hủy', 1000);
  const updated = await db.prepare(
    `UPDATE fattening_sales SET status = 'cancelled', cancelled_by = ?, cancelled_at = now_utc_text(),
       cancellation_reason = ?, updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(req.user.id, reason, id);
  await db.prepare('UPDATE fattening_batches SET updated_at = now_utc_text(), version = version + 1 WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_sale', id, 'cancel', sale, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.post('/batches/:id/feed', requireRole(...MUTATORS), transactional(async (req, res) => {
  const batch = await requireBatch(req, req.params.id, { lock: true });
  if (batch.status !== 'active') invalid('Chỉ lứa đang nuôi mới được ghi cám', 409);
  const from = isoDate(req.body.from_date, 'Từ ngày');
  const to = isoDate(req.body.to_date, 'Đến ngày');
  if (from < dateOnly(batch.arrival_date) || to < from) invalid('Khoảng ngày cám không hợp lệ');
  if (from !== to) invalid('Lượng cám phát sinh cần ghi theo từng ngày riêng');
  const bags = decimal(req.body.bags, 'Số bao cám');
  const bagWeight = req.body.bag_weight_kg == null || req.body.bag_weight_kg === '' ? '25' : decimal(req.body.bag_weight_kg, 'Kg mỗi bao');
  const isSummary = req.body.is_summary === true;
  const active = await db.prepare("SELECT is_summary FROM fattening_feed_records WHERE batch_id = ? AND status = 'active'").all(batch.id);
  if (isSummary && active.length) invalid('Chỉ ghi tổng cám khi lứa chưa có bản ghi cám chi tiết');
  if (!isSummary && active.some((row) => row.is_summary)) invalid('Đã có bản ghi tổng cám; hủy bản ghi đó trước khi thêm chi tiết');
  const info = await db.prepare(
    `INSERT INTO fattening_feed_records (batch_id, from_date, to_date, bags, bag_weight_kg, brand, note, is_summary, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).run(batch.id, from, to, bags, bagWeight, optionalText(req.body.brand, 'Thương hiệu', 120),
    optionalText(req.body.note, 'Ghi chú', 1000), isSummary, req.user.id);
  const feed = await db.prepare('SELECT * FROM fattening_feed_records WHERE id = ?').get(info.lastInsertRowid);
  await db.prepare('UPDATE fattening_batches SET updated_at = now_utc_text(), version = version + 1 WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_feed', feed.id, 'create', null, feed);
  res.status(201).json(feed);
}));

router.post('/feed/:id/cancel', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Lần ghi cám');
  const feed = await db.prepare('SELECT * FROM fattening_feed_records WHERE id = ? FOR UPDATE').get(id);
  if (!feed || feed.status !== 'active') invalid('Không tìm thấy bản ghi cám còn hiệu lực', 404);
  const batch = await assertEditableBatch(req, feed.batch_id);
  await assertVersion('fattening_feed_records', id, req.body.expected_version, 'Bản ghi cám');
  const reason = requiredText(req.body.reason, 'Lý do hủy', 1000);
  const updated = await db.prepare(
    `UPDATE fattening_feed_records SET status = 'cancelled', cancelled_by = ?, cancelled_at = now_utc_text(),
       cancellation_reason = ?, updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(req.user.id, reason, id);
  await db.prepare('UPDATE fattening_batches SET updated_at = now_utc_text(), version = version + 1 WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_feed', id, 'cancel', feed, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.post('/batches/:id/mortalities', requireRole(...MUTATORS), transactional(async (req, res) => {
  const batch = await requireBatch(req, req.params.id, { lock: true });
  if (batch.status !== 'active') invalid('Chỉ lứa đang nuôi mới được ghi chết', 409);
  const date = isoDate(req.body.death_date, 'Ngày chết');
  if (date < dateOnly(batch.arrival_date)) invalid('Ngày ghi chết không được trước ngày nhập');
  const count = positiveInteger(req.body.pig_count, 'Số con chết');
  await assertTimeline(batch, date, count);
  const info = await db.prepare(
    `INSERT INTO fattening_mortalities (batch_id, death_date, pig_count, note, created_by)
     VALUES (?, ?, ?, ?, ?) RETURNING id`
  ).run(batch.id, date, count, optionalText(req.body.note, 'Nguyên nhân/ghi chú', 1000), req.user.id);
  const death = await db.prepare('SELECT * FROM fattening_mortalities WHERE id = ?').get(info.lastInsertRowid);
  await db.prepare('UPDATE fattening_batches SET updated_at = now_utc_text(), version = version + 1 WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_mortality', death.id, 'create', null, death);
  res.status(201).json(death);
}));

router.post('/mortalities/:id/cancel', requireRole(...MUTATORS), transactional(async (req, res) => {
  const id = positiveId(req.params.id, 'Bản ghi chết');
  const mortality = await db.prepare('SELECT * FROM fattening_mortalities WHERE id = ? FOR UPDATE').get(id);
  if (!mortality || mortality.status !== 'active') invalid('Không tìm thấy bản ghi chết còn hiệu lực', 404);
  const batch = await assertEditableBatch(req, mortality.batch_id);
  await assertVersion('fattening_mortalities', id, req.body.expected_version, 'Bản ghi chết');
  const reason = requiredText(req.body.reason, 'Lý do hủy', 1000);
  const updated = await db.prepare(
    `UPDATE fattening_mortalities SET status = 'cancelled', cancelled_by = ?, cancelled_at = now_utc_text(),
       cancellation_reason = ?, updated_at = now_utc_text(), version = version + 1 WHERE id = ? RETURNING *`
  ).run(req.user.id, reason, id);
  await db.prepare('UPDATE fattening_batches SET updated_at = now_utc_text(), version = version + 1 WHERE id = ?').run(batch.id);
  await recordAudit(db, req.user, 'fattening_mortality', id, 'cancel', mortality, updated.rows[0]);
  res.json(updated.rows[0]);
}));

router.get('/report', asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 500);
  const offset = Math.max(Number.parseInt(req.query.offset, 10) || 0, 0);
  const result = await batchReportRows(req, req.query, { limit, offset }, { activeReportOnly: true });
  res.json({ ...result, limit, offset });
}));

router.get('/report/export', asyncHandler(async (req, res) => {
  const { rows } = await batchReportRows(req, req.query, null, { activeReportOnly: true });
  const workbook = new ExcelJS.Workbook();
  const summarySheet = workbook.addWorksheet('Tong hop lo');
  setExcelColumns(summarySheet, [
    ['Trại', 'farm_name', 22], ['Chủ trại', 'owner_name', 24], ['Nhân viên phụ trách', 'market_staff_name', 24],
    ['Mã lứa', 'batch_code', 18], ['Ngày vào', 'arrival_date', 14, 'date'], ['Số con vào', 'initial_count', 12, 'number'],
    ['Kg tại chỗ mua', 'purchase_weight_kg', 16, 'number'], ['Kg đầu vào tại trại', 'farm_weight_kg', 18, 'number'],
    ['Hao hụt vận chuyển (kg)', 'transport_loss_kg', 20, 'number'], ['Ngày bán đầu tiên', 'first_sale_date', 16, 'date'],
    ['Ngày ra cuối', 'last_sale_date', 16, 'date'], ['Tổng số con bán', 'sold_count', 15, 'number'], ['Số chết', 'dead_count', 10, 'number'],
    ['Số còn lại', 'remaining_count', 12, 'number'], ['Tổng kg bán', 'total_sold_weight_kg', 15, 'number'],
    ['Tăng trọng ròng (kg)', 'net_growth_kg', 18, 'number'], ['Tổng bao cám', 'feed_bags', 14, 'number'],
    ['Kg tăng trọng/Bao', 'kg_per_bag', 18, 'number'], ['Trạng thái', 'status', 14],
    ['Ghi chú chỉ số', 'index_note', 44],
  ]);
  for (const row of rows) {
    const reportSummary = row.summary;
    const isClosed = row.status === 'closed';
    const metrics = reportSummary.metrics_status === 'ready';
    const dateString = (value) => dateOnly(value) || '';
    const asExcelDate = (value) => {
      const date = dateString(value);
      return date ? new Date(`${date}T00:00:00.000Z`) : '';
    };
    summarySheet.addRow({
      farm_name: row.farm_name, owner_name: row.owner_name || '', market_staff_name: row.market_staff_name || '',
      batch_code: row.batch_code, arrival_date: asExcelDate(row.arrival_date), initial_count: row.initial_count ?? '',
      purchase_weight_kg: row.purchase_weight_kg == null ? '' : Number(row.purchase_weight_kg),
      farm_weight_kg: row.farm_weight_kg == null ? '' : Number(row.farm_weight_kg),
      transport_loss_kg: row.transport_loss_kg == null ? '' : Number(row.transport_loss_kg),
      first_sale_date: asExcelDate(row.first_sale_date), last_sale_date: asExcelDate(row.last_sale_date),
      sold_count: row.sold_count, dead_count: row.dead_count, remaining_count: row.remaining_count,
      total_sold_weight_kg: Number(row.total_sold_weight_kg),
      net_growth_kg: metrics ? Number(row.net_growth_kg) : isClosed ? 'Chưa đủ dữ liệu' : 'Chưa chốt',
      feed_bags: Number(row.feed_bags),
      kg_per_bag: metrics ? Number(row.kg_per_bag) : isClosed ? 'Chưa đủ dữ liệu' : 'Chưa chốt',
      status: row.status === 'draft' ? 'Nháp' : row.status === 'active' ? 'Đang nuôi' : 'Đã đóng',
      index_note: [
        row.includes_mortality ? 'Chỉ số tăng trọng ròng có bao gồm ảnh hưởng hao hụt đàn.' : '',
        reportSummary.mixed_bag_sizes ? 'Có nhiều quy cách bao cám.' : '',
      ].filter(Boolean).join(' '),
    });
  }
  const salesSheet = workbook.addWorksheet('Chi tiet ban');
  setExcelColumns(salesSheet, [['Mã lứa', 'batch_code', 18], ['Ngày bán', 'sale_date', 14, 'date'], ['Số con', 'pig_count', 12, 'number'], ['Tổng kg bán', 'total_weight_kg', 16, 'number'], ['Ghi chú', 'note', 30], ['Trạng thái', 'status', 14], ['Lý do hủy', 'cancellation_reason', 30]]);
  const feedSheet = workbook.addWorksheet('Chi tiet cam');
  setExcelColumns(feedSheet, [['Mã lứa', 'batch_code', 18], ['Từ ngày', 'from_date', 14, 'date'], ['Đến ngày', 'to_date', 14, 'date'], ['Số bao', 'bags', 12, 'number'], ['Kg/bao', 'bag_weight_kg', 12, 'number'], ['Thương hiệu', 'brand', 20], ['Ghi chú', 'note', 30], ['Trạng thái', 'status', 14], ['Lý do hủy', 'cancellation_reason', 30]]);
  const deathsSheet = workbook.addWorksheet('Heo benh chet');
  setExcelColumns(deathsSheet, [['Mã lứa', 'batch_code', 18], ['Ngày', 'death_date', 14, 'date'], ['Số heo chết', 'pig_count', 12, 'number'], ['Nguyên nhân/Ghi chú', 'note', 34], ['Trạng thái', 'status', 14], ['Lý do hủy', 'cancellation_reason', 30]]);
  const asExcelDate = (value) => {
    const date = dateOnly(value);
    return date ? new Date(`${date}T00:00:00.000Z`) : '';
  };
  for (const batch of rows) {
    for (const sale of batch.sales) salesSheet.addRow({ batch_code: batch.batch_code, sale_date: asExcelDate(sale.sale_date), pig_count: Number(sale.pig_count), total_weight_kg: Number(sale.total_weight_kg), note: sale.note || '', status: sale.status, cancellation_reason: sale.cancellation_reason || '' });
    for (const feed of batch.feed_records) feedSheet.addRow({ batch_code: batch.batch_code, from_date: asExcelDate(feed.from_date), to_date: asExcelDate(feed.to_date), bags: Number(feed.bags), bag_weight_kg: Number(feed.bag_weight_kg), brand: feed.brand || '', note: feed.note || '', status: feed.status, cancellation_reason: feed.cancellation_reason || '' });
    for (const death of batch.mortalities) deathsSheet.addRow({ batch_code: batch.batch_code, death_date: asExcelDate(death.death_date), pig_count: Number(death.pig_count), note: death.note || '', status: death.status, cancellation_reason: death.cancellation_reason || '' });
  }
  const buffer = await workbook.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="bao-cao-heo-got-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.send(buffer);
}));

router.get('/permissions', requireRole('admin'), asyncHandler(async (req, res) => {
  const farmId = req.query.farm_id ? positiveId(req.query.farm_id, 'Trại') : null;
  const params = [];
  let where = "u.role = 'viewer'";
  if (farmId) { params.push(farmId); where += ` AND (p.farm_id = $${params.length} OR p.farm_id IS NULL)`; }
  res.json(await db.prepare(
    `SELECT u.id AS user_id, u.username, u.full_name, f.id AS farm_id, f.name AS farm_name,
            (p.user_id IS NOT NULL) AS granted
     FROM users u CROSS JOIN farms f
     LEFT JOIN farm_feature_permissions p ON p.user_id = u.id AND p.farm_id = f.id AND p.feature = 'fattening'
     WHERE ${where} AND f.status = 'active' ORDER BY f.name, u.username`
  ).all(...params));
}));

router.put('/permissions/:userId/:farmId', requireRole('admin'), transactional(async (req, res) => {
  const userId = positiveId(req.params.userId, 'Người xem');
  const farmId = positiveId(req.params.farmId, 'Trại');
  if (typeof req.body.granted !== 'boolean') invalid('Trường granted phải là true hoặc false');
  const user = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'viewer'").get(userId);
  if (!user) invalid('Chỉ cấp quyền phân hệ này cho tài khoản người xem');
  const farm = await db.prepare('SELECT id FROM farms WHERE id = ?').get(farmId);
  if (!farm) invalid('Không tìm thấy trại', 404);
  const before = await db.prepare("SELECT * FROM farm_feature_permissions WHERE user_id = ? AND farm_id = ? AND feature = 'fattening'").get(userId, farmId);
  if (req.body.granted) {
    await db.prepare(
      `INSERT INTO farm_feature_permissions (user_id, farm_id, feature, granted_by)
       VALUES (?, ?, 'fattening', ?) ON CONFLICT (user_id, farm_id, feature) DO UPDATE SET granted_by = EXCLUDED.granted_by`
    ).run(userId, farmId, req.user.id);
  } else {
    await db.prepare("DELETE FROM farm_feature_permissions WHERE user_id = ? AND farm_id = ? AND feature = 'fattening'").run(userId, farmId);
  }
  const after = await db.prepare("SELECT * FROM farm_feature_permissions WHERE user_id = ? AND farm_id = ? AND feature = 'fattening'").get(userId, farmId);
  await recordAudit(db, req.user, 'farm_feature_permission', userId, req.body.granted ? 'grant' : 'revoke',
    { farm_id: farmId, permission: before }, { farm_id: farmId, permission: after });
  res.json({ granted: Boolean(after) });
}));

module.exports = router;
