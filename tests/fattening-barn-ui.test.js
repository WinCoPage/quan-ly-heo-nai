const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function setup({ post, refreshError } = {}) {
  const handlers = {};
  const alerts = [];
  const submit = { disabled: false };
  let resets = 0;
  let listRequests = 0;
  const barnForm = {
    addEventListener(type, handler) { handlers.barn = handler; },
    querySelector() { return submit; },
    reset() { resets++; },
  };
  const form = { addEventListener() {} };
  const barnFarm = { value: '7', addEventListener() {} };
  const elements = {
    '#fatFarmRows': {},
    '#ownerCreateForm': form,
    '#farmCreateForm': form,
    '#barnFarm': barnFarm,
    '#barnCreateForm': barnForm,
    '#barnRows': {},
  };
  const container = {
    dataset: {},
    querySelector(selector) { return elements[selector] || null; },
    querySelectorAll() { return []; },
  };
  const context = {
    state: { user: { id: 2, full_name: 'Staff' } },
    safeText: (value) => String(value),
    alert: (message) => alerts.push(message),
    FormData: class {
      constructor(element) { assert.equal(element, barnForm); }
      entries() { return Object.entries({ code: 'C1', name: 'Chuồng 1' }); }
    },
    api: async (url, options) => {
      if (url === '/fattening/farms?include_archived=1') return [{ id: 7, name: 'Farm', status: 'active', market_staff_id: 2 }];
      if (url === '/fattening/owners?include_archived=1') return [];
      if (url === '/fattening/farms/7/barns' && options?.method === 'POST') return post();
      if (url === '/fattening/farms/7/barns') {
        listRequests++;
        if (listRequests > 1 && refreshError) throw new Error('Lỗi tải');
        return listRequests > 1 ? [{ id: 1, code: 'C1', name: 'Chuồng 1', status: 'active' }] : [];
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'fattening.js'), 'utf8'), context);
  await context.renderFatteningFarms(container, { role: 'market_staff', admin: false });
  return { handlers, alerts, submit, elements, barnForm, resets: () => resets, listRequests: () => listRequests };
}

test('adding a barn resets and refreshes after the submit event has completed', async () => {
  let resolvePost;
  const post = () => new Promise((resolve) => { resolvePost = resolve; });
  const ui = await setup({ post });
  const event = { currentTarget: ui.barnForm, preventDefault() {} };
  const pending = ui.handlers.barn(event);
  assert.equal(ui.submit.disabled, true);
  event.currentTarget = null;
  resolvePost({ id: 1 });
  await pending;
  assert.equal(ui.resets(), 1);
  assert.equal(ui.listRequests(), 2);
  assert.match(ui.elements['#barnRows'].innerHTML, /Chuồng 1/);
  assert.equal(ui.submit.disabled, false);
  assert.deepEqual(ui.alerts, []);
});

test('barn submission surfaces failures and distinguishes a saved barn from a refresh error', async () => {
  const failed = await setup({ post: async () => { throw new Error('Mã chuồng bị trùng'); } });
  await failed.handlers.barn({ currentTarget: failed.barnForm, preventDefault() {} });
  assert.equal(failed.resets(), 0);
  assert.equal(failed.submit.disabled, false);
  assert.deepEqual(failed.alerts, ['Mã chuồng bị trùng']);

  const refreshFailed = await setup({ post: async () => ({ id: 1 }), refreshError: true });
  await refreshFailed.handlers.barn({ currentTarget: refreshFailed.barnForm, preventDefault() {} });
  assert.equal(refreshFailed.resets(), 1);
  assert.equal(refreshFailed.submit.disabled, false);
  assert.deepEqual(refreshFailed.alerts, ['Đã thêm chuồng, nhưng không tải được danh sách: Lỗi tải']);
});
