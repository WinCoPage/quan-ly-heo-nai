const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function setup(role = 'market_staff') {
  const calls = [];
  const alerts = [];
  const entries = [{
    id: 8, entry_date: '2026-01-02', type: 'income', amount: 100,
    description: 'Thu khác', status: 'active', version: 1, creator_name: 'Nhân viên',
  }, {
    id: 9, entry_date: '2026-01-03', type: 'expense', amount: 50,
    description: 'Đã hủy', status: 'cancelled', cancellation_reason: 'Nhầm',
  }];
  const element = () => ({
    value: '', innerHTML: '', textContent: '', hidden: false, disabled: false, handlers: {},
    addEventListener(type, handler) { this.handlers[type] = handler; },
    focus() {},
  });
  const farm = element();
  const batch = element();
  const info = element();
  const title = element();
  const cancelEdit = element();
  const submit = element();
  const fields = Object.fromEntries(['entry_date', 'type', 'amount', 'description'].map((name) => [name, element()]));
  const form = element();
  form.elements = { namedItem(name) { return fields[name]; } };
  form.querySelector = () => submit;
  form.reset = () => { Object.values(fields).forEach((field) => { field.value = ''; }); };
  const edit = element();
  edit.dataset = { editLedger: '8' };
  const cancel = element();
  cancel.dataset = { cancelLedger: '8' };
  const content = element();
  content.querySelector = (selector) => ({
    '#ledgerForm': form, '#ledgerFormTitle': title, '#ledgerCancelEdit': cancelEdit,
  })[selector];
  content.querySelectorAll = (selector) => ({
    '[data-edit-ledger]': [edit], '[data-cancel-ledger]': [cancel],
  })[selector] || [];
  const container = element();
  container.querySelector = (selector) => ({
    '#ledgerFarm': farm, '#ledgerBatch': batch, '#ledgerBatchInfo': info, '#ledgerContent': content,
  })[selector];
  let failRefresh = false;
  const context = {
    safeText: (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    todayVN: () => new Date('2026-01-05T00:00:00Z'),
    alert: (message) => alerts.push(message),
    prompt: () => 'Ghi nhầm',
    FormData: class {
      entries() { return Object.entries(fields).map(([name, field]) => [name, field.value]); }
    },
    api: async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith('/fattening/farms')) return [{ id: 1, name: 'Trại', status: 'active' }];
      if (url.startsWith('/fattening/batches?')) {
        const secondPage = url.includes('offset=500');
        const rows = secondPage ? [{
          id: 501, batch_code: 'Lứa 501', barn_code: 'C1', barn_name: 'Chuồng 1',
          barn_status: 'archived', status: 'closed',
        }] : Array.from({ length: 500 }, (_, i) => ({ id: i + 1, batch_code: `Lứa ${i + 1}` }));
        return { rows, total: 501 };
      }
      if (url === '/fattening/batches/501/ledger' && !options) {
        if (failRefresh) throw new Error('Mất kết nối');
        return { rows: entries, total_income: 100, total_expense: 0, balance: 100 };
      }
      if (options) return {};
      throw new Error(`Unexpected request: ${url}`);
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'fattening.js'), 'utf8'), context);
  await context.renderFatteningLedger(container, { role });
  farm.value = '1';
  await farm.handlers.change();
  batch.value = '501';
  await batch.handlers.change();
  return { calls, alerts, farm, batch, info, content, form, fields, edit, cancel, submit,
    setFailRefresh: () => { failRefresh = true; } };
}

test('ledger loads every batch page and shows closed batches and archived barns', async () => {
  const ui = await setup();
  assert.equal(ui.calls.filter((call) => call.url.startsWith('/fattening/batches?')).length, 2);
  assert.match(ui.batch.innerHTML, /Lứa 501/);
  assert.match(ui.info.textContent, /Chuồng 1 \(đã lưu trữ\).*Đã đóng/);
  assert.match(ui.content.innerHTML, /Tổng thu/);
  assert.match(ui.content.innerHTML, /Lịch sử khoản đã hủy/);
  assert.match(ui.content.innerHTML, /Nhầm/);
});

test('staff edit and cancel send versions, and a successful save reports refresh failure distinctly', async () => {
  const ui = await setup();
  ui.edit.handlers.click();
  assert.equal(ui.fields.description.value, 'Thu khác');
  ui.fields.amount.value = '200';
  await ui.form.handlers.submit({ preventDefault() {} });
  const patch = ui.calls.find((call) => call.options?.method === 'PATCH');
  assert.equal(patch.url, '/fattening/ledger/8');
  assert.equal(JSON.parse(patch.options.body).expected_version, 1);
  assert.equal(JSON.parse(patch.options.body).amount, '200');
  await ui.cancel.handlers.click();
  const cancel = ui.calls.find((call) => call.url === '/fattening/ledger/8/cancel');
  assert.deepEqual(JSON.parse(cancel.options.body), { reason: 'Ghi nhầm', expected_version: 1 });
  ui.setFailRefresh();
  await ui.form.handlers.submit({ preventDefault() {} });
  assert.match(ui.alerts[0], /Đã lưu khoản thu chi, nhưng không tải lại được bảng kê/);
});

test('admin can view archived data without mutation controls', async () => {
  const ui = await setup('admin');
  assert.match(ui.calls[0].url, /include_archived=1/);
  assert.match(ui.calls[1].url, /include_archived=1/);
  assert.match(ui.content.innerHTML, /Admin chỉ xem bảng kê/);
  assert.doesNotMatch(ui.content.innerHTML, /id="ledgerForm"/);
  assert.doesNotMatch(ui.content.innerHTML, /data-edit-ledger/);
});

test('farm owner can view ledger data without mutation controls', async () => {
  const ui = await setup('farm_owner');
  assert.doesNotMatch(ui.calls[0].url, /include_archived=1/);
  assert.doesNotMatch(ui.content.innerHTML, /id="ledgerForm"/);
  assert.doesNotMatch(ui.content.innerHTML, /data-edit-ledger|data-cancel-ledger/);
});
