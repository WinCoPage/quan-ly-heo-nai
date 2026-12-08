const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadUi(batch) {
  const box = {
    innerHTML: '',
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  const context = {
    api: async () => batch,
    safeText: (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    fatteningNumber: (value) => value == null ? '—' : new Intl.NumberFormat('vi-VN').format(Number(value)),
    fatteningDate: (value) => value ? String(value).slice(0, 10).split('-').reverse().join('/') : '—',
    fatteningStatus: (value) => value,
    formatTimestamp: () => '—',
    todayVN: () => new Date('2026-12-08T00:00:00Z'),
    alert() {},
    confirm: () => true,
    prompt: () => null,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'fattening.js'), 'utf8'), context);
  return { context, box };
}

function fixture() {
  return {
    id: 1,
    farm_name: 'Trại kiểm thử',
    batch_code: 'LUA-01',
    status: 'closed',
    farm_status: 'active',
    arrival_date: '2026-11-07',
    initial_count: 256,
    purchase_weight_kg: '30000',
    farm_weight_kg: '29650',
    sales: [
      { sale_date: '2026-11-27', pig_count: 10, total_weight_kg: '1200', note: 'Heo bệnh, chết và đau chân', status: 'active' },
      { sale_date: '2026-12-02', pig_count: 246, total_weight_kg: '34971', note: '', status: 'active' },
      { sale_date: '2026-11-20', pig_count: 4, total_weight_kg: '500', note: 'Ghi nhầm', status: 'cancelled' },
    ],
    feed_records: [
      { from_date: '2026-11-13', to_date: '2026-12-05', bags: '681', bag_weight_kg: '25', brand: 'Gowin', note: '', status: 'active' },
      { from_date: '2026-11-13', to_date: '2026-12-05', bags: '746', bag_weight_kg: '25', brand: 'Gowin', note: 'nhầm', cancellation_reason: 'Ghi sai', status: 'cancelled' },
    ],
    feed_stock: {
      as_of_date: '2026-12-08',
      current: { bags: '50.000', kg: '1250.000' },
      daily_balances: { '2026-11-13': { bags: '50.000', kg: '1250.000' } },
      receipts: [{
        id: 4, entry_date: '2026-11-13', bags: '100.000', bag_weight_kg: '25.000',
        status: 'active', version: 1, brand: 'Gowin',
      }],
    },
    mortalities: [],
    reopen_logs: [],
    summary: {
      initial_count: 256, sold_count: 256, dead_count: 0, remaining_count: 0,
      farm_weight_kg: '29650.000', total_sold_weight_kg: '36171.000',
      feed_bags: '681.000', feed_kg: '17025.000', net_growth_kg: '6521.000',
      kg_per_bag: '9.59', metrics_status: 'ready', includes_mortality: false,
      mixed_bag_sizes: false,
    },
  };
}

test('batch code preview updates to the selected date and numeric barn code', () => {
  const { context } = loadUi(fixture());
  assert.equal(context.fatteningBatchCodePreview('2026-12-03', 'C5', 'Chuồng 5'), '03122026C5');
  assert.equal(context.fatteningBatchCodePreview('2026-12-01', 'C4 lương phong', 'Chuồng 4 lương phong'), '01122026C4');
  assert.equal(context.fatteningBatchCodePreview('2026-12-03', '', 'Chuồng 5'), '03122026C5');
  assert.equal(context.fatteningBatchCodePreview('', 'C5', 'Chuồng 5'), '');
  assert.equal(context.fatteningBatchCodePreview('2026-12-03', 'C', 'Chuồng'), '');
});

test('batch summary uses the overview table and includes sale notes for sick or dead pigs', () => {
  const batch = fixture();
  const { context } = loadUi(batch);
  const html = context.fatteningBatchSummary(batch, batch.summary);
  assert.match(html, /VÀO LỢN/);
  assert.match(html, /BÁN LỢN/);
  assert.match(html, /07\/11\/2026/);
  assert.match(html, /27\/11\/2026–02\/12\/2026/);
  assert.match(html, /29\.650/);
  assert.match(html, /36\.171/);
  assert.match(html, /681/);
  assert.match(html, /17\.025 kg/);
  assert.match(html, /6\.521 kg : 681 bao = 9,59 kg\/bao/);
  assert.match(html, /Heo bệnh, chết và đau chân/);
  assert.doesNotMatch(html, /Ghi nhầm/);
});

test('batch detail entirely hides cancelled feed records but keeps active feed entries', async () => {
  const batch = fixture();
  const { context, box } = loadUi(batch);
  await context.openFatteningBatch({ querySelector: () => box }, batch.id, { role: 'viewer', manager: false });
  assert.match(box.innerHTML, /TỔNG TRỌNG LƯỢNG TĂNG TRƯỞNG/);
  assert.match(box.innerHTML, /Gowin/);
  assert.match(box.innerHTML, /Tồn kho cám tổng trại/);
  assert.match(box.innerHTML, /50 bao \(1\.250 kg\)/);
  assert.doesNotMatch(box.innerHTML, /746/);
  assert.doesNotMatch(box.innerHTML, /Ghi sai|nhầm/);
});

test('farm stock entry uses a 25 kg default and consumption table replaces note with stock', () => {
  const { context } = loadUi(fixture());
  const panel = context.fatteningFeedStockPanel(fixture(), true);
  assert.match(panel, /name="bag_weight_kg"[^>]*value="25"/);
  assert.match(panel, /Lưu nhập kho/);
  const table = context.fatteningHistoryTable(
    [{ from_date: '2026-11-13', to_date: '2026-12-05', bags: '681', bag_weight_kg: '25', brand: 'Gowin', note: 'old note', status: 'active' }],
    'feed',
    false,
    { '2026-11-13': { bags: '50.000', kg: '1250.000' } }
  );
  assert.match(table, /Tồn kho cám tổng trại/);
  assert.match(table, /50 bao \(1\.250 kg\)/);
  assert.doesNotMatch(table, /Ghi chú\/Trạng thái/);
  assert.doesNotMatch(table, /old note/);
});
