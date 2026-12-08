// Sao lưu định kỳ cơ sở dữ liệu PostgreSQL (Neon).
// Ưu tiên dùng pg_dump nếu có sẵn trên máy/host; nếu không, tự sao lưu bằng Node (JSON) để
// vẫn hoạt động trên các môi trường không cài công cụ dòng lệnh PostgreSQL (ví dụ Render cron mặc định).
// Sử dụng: node scripts/backup-postgres.js
// Tuỳ chọn: BACKUP_DIR (mặc định: <thư mục dự án>/backups), BACKUP_RETENTION (mặc định: 14 bản gần nhất)
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL chưa được cấu hình.');
  process.exit(1);
}

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');
const RETENTION = Number(process.env.BACKUP_RETENTION) || 14;
const TABLES = [
  'farm_owners', 'farms', 'users', 'sows', 'sow_care_logs', 'sow_deletions', 'audit_logs',
  'breeding_animals', 'vaccination_events', 'barns', 'fattening_batches', 'fattening_sales',
  'fattening_feed_records', 'fattening_feed_receipts', 'fattening_mortalities', 'fattening_reopen_logs', 'fattening_ledger_entries',
  { name: 'farm_feature_permissions', orderBy: 'farm_id, user_id, feature' },
];

function quoteIdentifier(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

fs.mkdirSync(BACKUP_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

function tryPgDump() {
  const file = path.join(BACKUP_DIR, `backup-${stamp}.sql`);
  let result;
  try {
    result = spawnSync('pg_dump', ['--no-owner', '--no-privileges', '--format=plain', `--file=${file}`, DATABASE_URL], { stdio: 'inherit' });
  } catch (error) {
    return null; // pg_dump không có trong PATH
  }
  if (!result || result.error || result.status !== 0) return null;
  return file;
}

async function jsonFallback() {
  const pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: process.env.PGSSL_DISABLE === '1' ? false : { rejectUnauthorized: false },
  });
  const dump = {};
  try {
    const tableNames = TABLES.map((entry) => typeof entry === 'string' ? entry : entry.name);
    const existing = await pool.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [tableNames]
    );
    const existingTables = new Set(existing.rows.map((row) => row.table_name));
    for (const required of ['farms', 'users']) {
      if (!existingTables.has(required)) throw new Error(`Không tìm thấy bảng bắt buộc ${required}`);
    }
    const missing = tableNames.filter((table) => !existingTables.has(table));
    if (missing.length) console.warn(`Bỏ qua các bảng chưa tồn tại: ${missing.join(', ')}`);
    for (const entry of TABLES) {
      const table = typeof entry === 'string' ? entry : entry.name;
      if (!existingTables.has(table)) continue;
      const orderBy = typeof entry === 'string' ? 'id' : entry.orderBy;
      const orderSql = orderBy.split(',').map((column) => quoteIdentifier(column.trim())).join(', ');
      const { rows } = await pool.query(
        `SELECT * FROM public.${quoteIdentifier(table)} ORDER BY ${orderSql}`
      );
      dump[table] = rows;
    }
  } finally {
    await pool.end();
  }
  const file = path.join(BACKUP_DIR, `backup-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(dump, null, 2));
  return file;
}

function cleanupOldBackups() {
  const files = fs.readdirSync(BACKUP_DIR)
    .filter((f) => /^backup-.*\.(sql|json)$/.test(f))
    .map((f) => ({ f, t: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { f } of files.slice(RETENTION)) {
    fs.unlinkSync(path.join(BACKUP_DIR, f));
    console.log(`Đã xoá bản sao lưu cũ: ${f}`);
  }
}

(async () => {
  let file = tryPgDump();
  if (!file) {
    console.warn('Không tìm thấy pg_dump khả dụng, chuyển sang sao lưu JSON bằng Node.');
    file = await jsonFallback();
  }
  console.log(`Đã sao lưu vào: ${file}`);
  cleanupOldBackups();
})().catch((error) => {
  console.error('Sao lưu thất bại:', error.message);
  process.exitCode = 1;
});
