function fatteningDate(value) {
  if (!value) return '';
  const text = String(value).slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : text;
}

function fatteningNumber(value) {
  if (value == null || value === '') return '—';
  return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(Number(value));
}

function fatteningStatus(status) {
  return ({ draft: 'Nháp', active: 'Đang nuôi', closed: 'Đã đóng' })[status] || status;
}

function fatteningTodayIso() {
  return todayVN().toISOString().slice(0, 10);
}

function fatteningBatchCodePreview(arrivalDate, barnCode, barnName) {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(arrivalDate || '');
  const barnNumber = [barnCode, barnName]
    .map((value) => String(value || '').match(/(\d+)$/)?.[1])
    .find(Boolean);
  if (!date || !barnNumber || Number(barnNumber) <= 0) return '';
  return `${date[3]}${date[2]}${date[1]}C${Number(barnNumber)}`;
}

function fatteningBatchSummary(batch, summary) {
  const activeSales = (batch.sales || []).filter((item) => item.status !== 'cancelled');
  const saleDates = activeSales.map((item) => String(item.sale_date || '').slice(0, 10)).filter(Boolean).sort();
  const salePeriod = saleDates.length
    ? `${fatteningDate(saleDates[0])}${saleDates[0] === saleDates[saleDates.length - 1] ? '' : `–${fatteningDate(saleDates[saleDates.length - 1])}`}`
    : '—';
  const growthValue = summary.metrics_status === 'ready'
    ? fatteningNumber(summary.net_growth_kg)
    : summary.metrics_status === 'unclosed' ? 'Chưa chốt' : 'Chưa đủ dữ liệu';
  const growth = summary.metrics_status === 'ready' ? `${growthValue} kg` : growthValue;
  const growthPerBag = summary.metrics_status === 'ready'
    ? fatteningNumber(summary.kg_per_bag)
    : summary.metrics_status === 'unclosed' ? 'Chưa chốt' : 'Chưa đủ dữ liệu';
  const feedBags = fatteningNumber(summary.feed_bags);
  const growthFormula = summary.metrics_status === 'ready'
    ? `TỔNG TRỌNG LƯỢNG TĂNG TRƯỞNG ⇒ ${growthValue} kg : ${feedBags} bao = ${growthPerBag} kg/bao`
    : `TỔNG TRỌNG LƯỢNG TĂNG TRƯỞNG: ${growthValue} · Kg/bao: ${growthPerBag}`;
  const notes = activeSales.filter((item) => String(item.note || '').trim());
  return `<div class="table-wrap fattening-summary-wrap"><table class="fattening-summary-table">
    <thead><tr><th></th><th>Ngày</th><th>Sản phẩm</th><th>Số lượng (con)</th><th>Trọng lượng (kg)</th><th>Tổng cám (bao)</th></tr></thead>
    <tbody>
      <tr><th scope="row">VÀO LỢN</th><td>${safeText(fatteningDate(batch.arrival_date))}</td><td>Heo thịt</td>
        <td>${safeText(summary.initial_count)}</td><td>${safeText(fatteningNumber(summary.farm_weight_kg))}</td>
        <td rowspan="2">${safeText(feedBags)} bao<br><small>(${safeText(fatteningNumber(summary.feed_kg))} kg)</small></td></tr>
      <tr><th scope="row">BÁN LỢN</th><td>${safeText(salePeriod)}</td><td>Heo thịt</td>
        <td>${safeText(summary.sold_count)}</td><td>${safeText(fatteningNumber(summary.total_sold_weight_kg))}</td></tr>
      <tr class="fattening-summary-total"><th colspan="4">TỔNG TRỌNG LƯỢNG TĂNG</th>
        <td colspan="2">${safeText(growth)}</td></tr>
      <tr class="fattening-summary-growth"><td colspan="6"><strong>${safeText(growthFormula)}</strong></td></tr>
    </tbody>
  </table></div>
  <p class="fattening-summary-counts">Số nhập: ${safeText(summary.initial_count)} · Đã bán: ${safeText(summary.sold_count)} · Chết: ${safeText(summary.dead_count)} · Còn: ${safeText(summary.remaining_count)}</p>
  ${notes.length ? `<div class="fattening-summary-notes"><strong>Ghi chú các đợt bán (bao gồm heo bệnh, chết)</strong><ul>${notes.map((item) => `<li>${safeText(fatteningDate(item.sale_date))}: ${safeText(item.note)}</li>`).join('')}</ul></div>` : ''}
  ${summary.includes_mortality ? '<p class="hint">Số heo chết ở trên gồm các bản ghi chết cũ; ghi nhận heo bệnh/chết mới được thể hiện trong ghi chú đợt bán.</p>' : ''}`;
}

async function renderFatteningDashboard(container, { role }) {
  container.classList.add('fattening-dashboard');
  const manager = role === 'admin' || role === 'market_staff';
  const admin = role === 'admin';
  const tabs = [
    ...(manager ? [{ id: 'farms', label: 'Trại, chủ trại, chuồng' }] : []),
    { id: 'batches', label: 'Danh sách lứa' },
    ...(manager || role === 'farm_owner' ? [{ id: 'ledger', label: 'Bảng Kê Thu Chi' }] : []),
    { id: 'report', label: 'Báo cáo & Excel' },
    ...(admin ? [{ id: 'permissions', label: 'Quyền người xem' }] : []),
  ];
  container.innerHTML = `
    <nav class="tabs-main fattening-tabs">${tabs.map((tab, index) => `<button class="${index === 0 ? 'active' : ''}" data-fattening-tab="${tab.id}">${tab.label}</button>`).join('')}</nav>
    <div id="fatteningContent"><div class="card">Đang tải dữ liệu Heo gột...</div></div>`;
  const content = container.querySelector('#fatteningContent');
  const buttons = container.querySelectorAll('[data-fattening-tab]');
  async function show(tab) {
    buttons.forEach((button) => button.classList.toggle('active', button.dataset.fatteningTab === tab));
    try {
      if (tab === 'farms') await renderFatteningFarms(content, { role, admin });
      if (tab === 'batches') await renderFatteningBatches(content, { role, manager });
      if (tab === 'ledger') await renderFatteningLedger(content, { role });
      if (tab === 'report') await renderFatteningReport(content, { admin });
      if (tab === 'permissions') await renderFatteningPermissions(content);
    } catch (error) {
      content.innerHTML = `<div class="card"><p class="msg">${safeText(error.message)}</p></div>`;
    }
  }
  buttons.forEach((button) => button.addEventListener('click', () => show(button.dataset.fatteningTab)));
  if (tabs.length) await show(tabs[0].id);
}

async function renderFatteningLedger(container, { role }) {
  const admin = role === 'admin';
  const farms = await api(`/fattening/farms${admin ? '?include_archived=1' : ''}`);
  container.innerHTML = `
    <div class="card"><h3>Bảng Kê Thu Chi</h3>
      <p class="hint">Chỉ ghi khoản thu chi ngoài lề nhập thủ công; không tự cộng đợt bán hoặc lượng cám.</p>
      <div class="form-grid">
        <label>Trại<select id="ledgerFarm"><option value="">Chọn trại</option>${farms.map((farm) => `<option value="${farm.id}">${safeText(farm.name)}${farm.status !== 'active' ? ' (đã lưu trữ)' : ''}</option>`).join('')}</select></label>
        <label>Lứa / Chuồng<select id="ledgerBatch"><option value="">Chọn trại trước</option></select></label>
      </div>
      <p class="hint" id="ledgerBatchInfo">Chọn trại và lứa để xem bảng kê.</p>
    </div><div id="ledgerContent"></div>`;
  const farmSelect = container.querySelector('#ledgerFarm');
  const batchSelect = container.querySelector('#ledgerBatch');
  const info = container.querySelector('#ledgerBatchInfo');
  const content = container.querySelector('#ledgerContent');
  let batches = [];
  let editId = null;
  let entries = [];
  let batchRequest = 0;
  const barnLabel = (batch) => batch.barn_name
    ? `${batch.barn_code} — ${batch.barn_name}${batch.barn_status === 'archived' ? ' (đã lưu trữ)' : ''}`
    : 'Chưa gán chuồng';

  async function loadBatches() {
    const request = ++batchRequest;
    batches = [];
    editId = null;
    content.innerHTML = '';
    info.textContent = 'Chọn trại và lứa để xem bảng kê.';
    batchSelect.innerHTML = '<option value="">Chọn lứa</option>';
    if (!farmSelect.value) return;
    const selectedFarm = farmSelect.value;
    const loaded = [];
    let offset = 0;
    do {
      const result = await api(`/fattening/batches?farm_id=${encodeURIComponent(selectedFarm)}&limit=500&offset=${offset}${admin ? '&include_archived=1' : ''}`);
      if (request !== batchRequest) return;
      loaded.push(...result.rows);
      offset += result.rows.length;
      if (offset >= result.total) break;
      if (!result.rows.length) throw new Error('Không tải đủ danh sách lứa. Vui lòng chọn lại trại.');
    } while (true);
    batches = loaded;
    batchSelect.innerHTML = `<option value="">Chọn lứa</option>${batches.map((batch) => `<option value="${batch.id}">${safeText(batch.batch_code)} · ${safeText(barnLabel(batch))}${batch.archived_at ? ' (đã lưu trữ)' : ''}</option>`).join('')}`;
    if (!batches.length) info.textContent = 'Trại này chưa có lứa trong phạm vi được xem.';
  }

  async function loadLedger() {
    editId = null;
    content.innerHTML = '';
    const batch = batches.find((item) => Number(item.id) === Number(batchSelect.value));
    const farm = farms.find((item) => Number(item.id) === Number(farmSelect.value));
    if (!batch || !farm) {
      info.textContent = 'Chọn trại và lứa để xem bảng kê.';
      return;
    }
    const selectedId = String(batch.id);
    const result = await api(`/fattening/batches/${batch.id}/ledger`);
    if (batchSelect.value !== selectedId || Number(farmSelect.value) !== Number(farm.id)) return;
    entries = result.rows;
    const writable = role === 'market_staff' && farm.status === 'active' && !batch.archived_at;
    info.textContent = `Trại: ${farm.name} · Chuồng: ${barnLabel(batch)} · Lứa: ${batch.batch_code} (${fatteningStatus(batch.status)})${batch.archived_at ? ' · Đã lưu trữ' : ''}`;
    const active = entries.filter((entry) => entry.status === 'active');
    const cancelled = entries.filter((entry) => entry.status === 'cancelled');
    const rows = (items, allowEdit) => items.map((entry) => `<tr>
      <td>${safeText(fatteningDate(entry.entry_date))}</td><td>${entry.type === 'income' ? 'Thu' : 'Chi'}</td>
      <td>${safeText(fatteningNumber(entry.amount))} đ</td><td>${safeText(entry.description)}</td>
      <td>${safeText(entry.creator_name || entry.creator_username || '—')}</td>
      <td>${entry.status === 'cancelled' ? `Đã hủy: ${safeText(entry.cancellation_reason || '')}` : allowEdit ? `<button class="btn-sm" data-edit-ledger="${entry.id}">Sửa</button> <button class="btn-sm danger" data-cancel-ledger="${entry.id}">Hủy</button>` : ''}</td></tr>`).join('');
    const table = (items, allowEdit) => `<div class="table-wrap"><table><thead><tr><th>Ngày</th><th>Loại</th><th>Số tiền</th><th>Nội dung</th><th>Người ghi</th><th></th></tr></thead><tbody>${rows(items, allowEdit)}</tbody></table></div>`;
    content.innerHTML = `
      <div class="card"><div class="stats-grid">
        <div class="stat-card"><div class="stat-label">Tổng thu</div><div class="stat-value">${safeText(fatteningNumber(result.total_income))} đ</div></div>
        <div class="stat-card"><div class="stat-label">Tổng chi</div><div class="stat-value">${safeText(fatteningNumber(result.total_expense))} đ</div></div>
        <div class="stat-card"><div class="stat-label">Thu − chi</div><div class="stat-value">${safeText(fatteningNumber(result.balance))} đ</div></div>
      </div></div>
      ${writable ? `<div class="card"><h3 id="ledgerFormTitle">Thêm khoản thu chi</h3>
        <form id="ledgerForm" class="form-grid">
          <label>Ngày<input name="entry_date" type="date" required></label>
          <label>Loại<select name="type"><option value="income">Thu</option><option value="expense">Chi</option></select></label>
          <label>Số tiền (đồng)<input name="amount" type="number" min="1" max="9007199254740991" step="1" required></label>
          <label>Nội dung<input name="description" maxlength="1000" required></label>
          <button class="btn-sm primary" type="submit">Lưu khoản thu chi</button><button class="btn-sm" type="button" id="ledgerCancelEdit" hidden>Hủy sửa</button>
        </form></div>` : `<p class="hint">${admin ? 'Admin chỉ xem bảng kê.' : role === 'farm_owner' ? 'Tài khoản chủ trại chỉ được xem bảng kê.' : 'Trại hoặc lứa đã lưu trữ; không thể ghi thu chi.'}</p>`}
      <div class="card"><h3>Các khoản thu chi</h3>${active.length ? table(active, writable) : '<p class="hint">Chưa có khoản thu chi.</p>'}
        ${cancelled.length ? `<details><summary>Lịch sử khoản đã hủy</summary>${table(cancelled, false)}</details>` : ''}
      </div>`;
    if (!writable) return;
    const form = content.querySelector('#ledgerForm');
    const input = (name) => form.elements.namedItem(name);
    const resetForm = () => {
      editId = null;
      form.reset();
      input('entry_date').value = fatteningTodayIso();
      content.querySelector('#ledgerFormTitle').textContent = 'Thêm khoản thu chi';
      content.querySelector('#ledgerCancelEdit').hidden = true;
    };
    resetForm();
    content.querySelector('#ledgerCancelEdit').addEventListener('click', resetForm);
    content.querySelectorAll('[data-edit-ledger]').forEach((button) => button.addEventListener('click', () => {
      const entry = entries.find((item) => Number(item.id) === Number(button.dataset.editLedger));
      editId = entry.id;
      input('entry_date').value = String(entry.entry_date).slice(0, 10);
      input('type').value = entry.type;
      input('amount').value = entry.amount;
      input('description').value = entry.description;
      content.querySelector('#ledgerFormTitle').textContent = 'Sửa khoản thu chi';
      content.querySelector('#ledgerCancelEdit').hidden = false;
      input('entry_date').focus();
    }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('[type="submit"]');
      const data = Object.fromEntries(new FormData(form).entries());
      const entry = entries.find((item) => Number(item.id) === Number(editId));
      if (entry) data.expected_version = entry.version;
      button.disabled = true;
      try {
        await api(entry ? `/fattening/ledger/${entry.id}` : `/fattening/batches/${batch.id}/ledger`, {
          method: entry ? 'PATCH' : 'POST', body: JSON.stringify(data),
        });
      } catch (error) { alert(error.message); button.disabled = false; return; }
      try { await loadLedger(); }
      catch (error) { alert(`Đã lưu khoản thu chi, nhưng không tải lại được bảng kê: ${error.message}`); }
    });
    content.querySelectorAll('[data-cancel-ledger]').forEach((button) => button.addEventListener('click', async () => {
      const entry = entries.find((item) => Number(item.id) === Number(button.dataset.cancelLedger));
      const reason = prompt('Lý do hủy khoản thu chi:');
      if (!reason) return;
      button.disabled = true;
      try {
        await api(`/fattening/ledger/${entry.id}/cancel`, {
          method: 'POST', body: JSON.stringify({ reason, expected_version: entry.version }),
        });
      } catch (error) { alert(error.message); button.disabled = false; return; }
      try { await loadLedger(); }
      catch (error) { alert(`Đã hủy khoản thu chi, nhưng không tải lại được bảng kê: ${error.message}`); }
    }));
  }
  farmSelect.addEventListener('change', () => loadBatches().catch((error) => { info.textContent = error.message; }));
  batchSelect.addEventListener('change', () => loadLedger().catch((error) => { info.textContent = error.message; }));
}

async function renderFatteningFarms(container, { role, admin }) {
  const [farms, owners] = await Promise.all([api('/fattening/farms?include_archived=1'), api('/fattening/owners?include_archived=1')]);
  const activeFarms = farms.filter((farm) => farm.status === 'active');
  const activeOwners = owners.filter((owner) => owner.status !== 'archived');
  const includeArchived = admin && container.dataset.includeArchivedFarms === 'true';
  const shownOwners = includeArchived ? owners : activeOwners;
  const shownFarms = includeArchived ? farms : activeFarms;
  const marketStaff = admin ? await api('/users?role=market_staff&status=approved') : [];
  container.innerHTML = `
    <div class="card">
      <h3>Chủ trại và trại khách hàng</h3>
      <form id="ownerCreateForm" class="form-grid">
        <label>Tạo hồ sơ chủ trại<input name="full_name" required maxlength="120"></label>
        <label>Điện thoại<input name="phone" type="tel" inputmode="tel"></label>
        <label>Địa chỉ<input name="address" maxlength="500"></label>
        <label>Ghi chú<input name="note" maxlength="2000"></label>
        <button class="btn-sm primary" type="submit">Lưu chủ trại</button>
      </form>
      <hr>
      <form id="farmCreateForm" class="form-grid">
        <label>Tên trại<input name="name" required maxlength="120"></label>
        <label>Địa chỉ trại<input name="address" maxlength="500"></label>
        <label>Chủ trại<select name="owner_id"><option value="">Chưa chọn</option>${activeOwners.map((owner) => `<option value="${owner.id}">${safeText(owner.full_name)}${owner.phone ? ` · ${safeText(owner.phone)}` : ''}</option>`).join('')}</select></label>
        ${admin ? `<label>Nhân viên phụ trách<select name="market_staff_id"><option value="">Chưa phân công</option>${marketStaff.map((user) => `<option value="${user.id}">${safeText(user.full_name || user.username)}</option>`).join('')}</select></label>` : ''}
        <button class="btn-sm primary" type="submit">Thêm trại</button>
      </form>
      <p class="hint">Nhân viên thị trường tạo trại sẽ tự động được gán phụ trách. Chỉ admin được chuyển người phụ trách.</p>
      ${admin ? `<label><input id="includeArchivedFarms" type="checkbox" ${includeArchived ? 'checked' : ''}> Hiện chủ trại, trại và chuồng đã lưu trữ</label>` : ''}
    </div>
    <div class="card"><h3>Hồ sơ chủ trại</h3>
      <div class="table-wrap"><table><thead><tr><th>Họ tên</th><th>Điện thoại</th><th>Địa chỉ</th><th>Ghi chú</th><th>Trạng thái</th><th></th></tr></thead><tbody>
      ${shownOwners.length ? shownOwners.map((owner) => `<tr><td>${safeText(owner.full_name)}</td><td>${safeText(owner.phone || '')}</td><td>${safeText(owner.address || '')}</td><td>${safeText(owner.note || '')}</td><td>${safeText(owner.status === 'archived' ? 'Đã lưu trữ' : 'Đang hoạt động')}</td><td>${owner.status === 'archived' ? (admin ? `<button class="btn-sm" data-restore-owner="${owner.id}">Khôi phục</button>` : '') : `<button class="btn-sm" data-edit-owner="${owner.id}">Sửa</button>${admin ? ` <button class="btn-sm" data-archive-owner="${owner.id}">Lưu trữ</button>` : ''}`}</td></tr>`).join('') : '<tr><td colspan="6">Chưa có hồ sơ chủ trại trong phạm vi.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="card"><h3>Danh sách trại</h3>
      <div class="table-wrap"><table><thead><tr><th>Trại</th><th>Chủ trại</th><th>Địa chỉ</th><th>Phụ trách</th><th>Trạng thái</th><th></th></tr></thead>
      <tbody id="fatFarmRows"></tbody></table></div></div>
    <div class="card"><h3>Chuồng</h3>
      <label>Chọn trại<select id="barnFarm">${activeFarms.map((farm) => `<option value="${farm.id}">${safeText(farm.name)}</option>`).join('')}</select></label>
      <form id="barnCreateForm" class="form-grid">
        <label>Mã chuồng<input name="code" required maxlength="40"></label>
        <label>Tên chuồng<input name="name" required maxlength="120"></label>
        <label>Sức chứa (không bắt buộc)<input name="capacity" type="number" min="1" step="1"></label>
        <label>Ghi chú<input name="note" maxlength="1000"></label>
        <button class="btn-sm primary" type="submit">Thêm chuồng</button>
      </form><div id="barnRows"></div>
    </div>`;
  const farmRows = container.querySelector('#fatFarmRows');
  farmRows.innerHTML = shownFarms.length ? shownFarms.map((farm) => {
    const owner = owners.find((item) => item.id === farm.owner_id);
    const responsible = marketStaff.find((item) => item.id === farm.market_staff_id);
    return `<tr><td>${safeText(farm.name)}</td><td>${safeText(owner?.full_name || '—')}</td><td>${safeText(farm.address || '')}</td>
      <td>${safeText(responsible?.full_name || (role === 'market_staff' && Number(farm.market_staff_id) === Number(state.user.id) ? state.user.full_name || state.user.username : farm.market_staff_id ? 'Nhân viên đã ngừng hoạt động' : 'Chưa gán'))}</td>
      <td>${safeText(farm.status === 'active' ? 'Đang hoạt động' : 'Đã lưu trữ')}</td>
      <td>${admin ? (farm.status === 'active' ? `<button class="btn-sm" data-edit-farm="${farm.id}">Sửa</button> <button class="btn-sm" data-archive-farm="${farm.id}">Lưu trữ</button>` : `<button class="btn-sm" data-restore-farm="${farm.id}">Khôi phục</button>`) : ''}</td></tr>`;
  }).join('') : '<tr><td colspan="6">Chưa có trại trong phạm vi được cấp.</td></tr>';
  const farmArchiveToggle = container.querySelector('#includeArchivedFarms');
  if (farmArchiveToggle) farmArchiveToggle.addEventListener('change', async () => {
    container.dataset.includeArchivedFarms = String(farmArchiveToggle.checked);
    try { await renderFatteningFarms(container, { role, admin }); }
    catch (error) { alert(error.message); }
  });
  container.querySelectorAll('[data-archive-owner], [data-restore-owner]').forEach((button) => button.addEventListener('click', async () => {
    const restoring = button.hasAttribute('data-restore-owner');
    const id = button.dataset.restoreOwner || button.dataset.archiveOwner;
    if (!confirm(`${restoring ? 'Khôi phục' : 'Lưu trữ'} hồ sơ chủ trại này? Dữ liệu và liên kết hiện có sẽ được giữ nguyên.`)) return;
    try {
      await api(`/fattening/owners/${id}/${restoring ? 'restore' : 'archive'}`, { method: 'POST' });
      await renderFatteningFarms(container, { role, admin });
    } catch (error) { alert(error.message); }
  }));
  container.querySelectorAll('[data-archive-farm], [data-restore-farm]').forEach((button) => button.addEventListener('click', async () => {
    const restoring = button.hasAttribute('data-restore-farm');
    const id = button.dataset.restoreFarm || button.dataset.archiveFarm;
    if (!confirm(`${restoring ? 'Khôi phục' : 'Lưu trữ'} trại này? Dữ liệu và hồ sơ liên quan sẽ được giữ nguyên.`)) return;
    try {
      await api(`/farms/${id}/${restoring ? 'restore' : 'archive'}`, { method: 'POST' });
      await renderFatteningFarms(container, { role, admin });
    } catch (error) { alert(error.message); }
  }));
  container.querySelectorAll('[data-edit-owner]').forEach((button) => button.addEventListener('click', async () => {
    const owner = owners.find((item) => item.id === Number(button.dataset.editOwner));
    const full_name = prompt('Họ tên chủ trại:', owner.full_name);
    if (full_name === null) return;
    const phone = prompt('Số điện thoại:', owner.phone || '');
    if (phone === null) return;
    const address = prompt('Địa chỉ:', owner.address || '');
    if (address === null) return;
    const note = prompt('Ghi chú:', owner.note || '');
    if (note === null) return;
    try {
      await api(`/fattening/owners/${owner.id}`, { method: 'PATCH', body: JSON.stringify({ full_name, phone, address, note }) });
      await renderFatteningFarms(container, { role, admin });
    } catch (error) { alert(error.message); }
  }));
  container.querySelectorAll('[data-edit-farm]').forEach((button) => button.addEventListener('click', async () => {
    const farm = farms.find((item) => item.id === Number(button.dataset.editFarm));
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<div class="modal"><h3>Sửa thông tin trại</h3><form id="farmEditForm" class="form-grid">
      <label>Tên trại<input name="name" required maxlength="120" value="${safeText(farm.name)}"></label>
      <label>Địa chỉ<input name="address" maxlength="500" value="${safeText(farm.address || '')}"></label>
      <label>Chủ trại<select name="owner_id"><option value="">Chưa chọn</option>${activeOwners.map((owner) => `<option value="${owner.id}" ${Number(owner.id) === Number(farm.owner_id) ? 'selected' : ''}>${safeText(owner.full_name)}</option>`).join('')}${farm.owner_id && !activeOwners.some((owner) => Number(owner.id) === Number(farm.owner_id)) ? `<option value="${farm.owner_id}" selected>${safeText(owners.find((owner) => Number(owner.id) === Number(farm.owner_id))?.full_name || 'Chủ trại đã lưu trữ')}</option>` : ''}</select></label>
      <label>Nhân viên phụ trách<select name="market_staff_id"><option value="">Chưa phân công</option>${marketStaff.map((user) => `<option value="${user.id}" ${Number(user.id) === Number(farm.market_staff_id) ? 'selected' : ''}>${safeText(user.full_name || user.username)}</option>`).join('')}</select></label>
      <p class="msg" id="farmEditMsg"></p><div class="modal-actions"><button type="button" class="btn-sm" id="closeFarmEdit">Huỷ</button><button class="btn-sm primary">Lưu</button></div>
    </form></div>`;
    document.body.appendChild(backdrop);
    backdrop.querySelector('#closeFarmEdit').addEventListener('click', () => backdrop.remove());
    backdrop.querySelector('#farmEditForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget).entries());
      data.owner_id = data.owner_id ? Number(data.owner_id) : null;
      data.market_staff_id = data.market_staff_id ? Number(data.market_staff_id) : null;
      try {
        await api(`/fattening/farms/${farm.id}`, { method: 'PATCH', body: JSON.stringify(data) });
        backdrop.remove();
        await renderFatteningFarms(container, { role, admin });
      } catch (error) { backdrop.querySelector('#farmEditMsg').textContent = error.message; }
    });
  }));
  container.querySelector('#ownerCreateForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form).entries());
    await api('/fattening/owners', { method: 'POST', body: JSON.stringify(data) });
    await renderFatteningFarms(container, { role, admin });
  });
  container.querySelector('#farmCreateForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    await api('/fattening/farms', { method: 'POST', body: JSON.stringify(data) });
    await renderFatteningFarms(container, { role, admin });
  });
  const barnFarm = container.querySelector('#barnFarm');
  const loadBarns = async () => {
    if (!barnFarm.value) {
      container.querySelector('#barnRows').innerHTML = '<p class="hint">Cần có trại đang hoạt động trước khi quản lý chuồng.</p>';
      return;
    }
    const barns = await api(`/fattening/farms/${barnFarm.value}/barns${includeArchived ? '?include_archived=1' : ''}`);
    container.querySelector('#barnRows').innerHTML = barns.length ? `
      <div class="table-wrap"><table><thead><tr><th>Mã</th><th>Tên</th><th>Sức chứa</th><th>Trạng thái</th><th></th></tr></thead><tbody>
      ${barns.map((barn) => `<tr><td>${safeText(barn.code)}</td><td>${safeText(barn.name)}</td><td>${safeText(barn.capacity ?? '—')}</td><td>${safeText(barn.status === 'active' ? 'Đang dùng' : 'Đã lưu trữ')}</td><td>${barn.status === 'active' ? `<button class="btn-sm" data-edit-barn="${barn.id}">Sửa</button>${admin ? ` <button class="btn-sm" data-archive-barn="${barn.id}">Lưu trữ</button>` : ''}` : (admin ? `<button class="btn-sm" data-restore-barn="${barn.id}">Khôi phục</button>` : '')}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="hint">Chưa có chuồng trong trại này.</p>';
    container.querySelectorAll('[data-archive-barn], [data-restore-barn]').forEach((button) => button.addEventListener('click', async () => {
      const restoring = button.hasAttribute('data-restore-barn');
      const id = button.dataset.restoreBarn || button.dataset.archiveBarn;
      if (!confirm(`${restoring ? 'Khôi phục' : 'Lưu trữ'} chuồng này? Lịch sử lứa liên quan sẽ được giữ nguyên.`)) return;
      try {
        await api(`/fattening/barns/${id}/${restoring ? 'restore' : 'archive'}`, { method: 'POST' });
        await loadBarns();
      } catch (error) { alert(error.message); }
    }));
    container.querySelectorAll('[data-edit-barn]').forEach((button) => button.addEventListener('click', async () => {
      const barn = barns.find((item) => item.id === Number(button.dataset.editBarn));
      const code = prompt('Mã chuồng:', barn.code);
      if (code === null) return;
      const name = prompt('Tên chuồng:', barn.name);
      if (name === null) return;
      const capacity = prompt('Sức chứa (để trống nếu không giới hạn):', barn.capacity ?? '');
      if (capacity === null) return;
      const note = prompt('Ghi chú:', barn.note || '');
      if (note === null) return;
      try {
        await api(`/fattening/barns/${barn.id}`, { method: 'PATCH', body: JSON.stringify({ code, name, capacity, note }) });
        await loadBarns();
      } catch (error) { alert(error.message); }
    }));
  };
  barnFarm.addEventListener('change', loadBarns);
  container.querySelector('#barnCreateForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!barnFarm.value) return alert('Vui lòng tạo hoặc chọn trại trước.');
    const form = event.currentTarget;
    const submit = form.querySelector('[type="submit"]');
    const data = Object.fromEntries(new FormData(form).entries());
    submit.disabled = true;
    try {
      await api(`/fattening/farms/${barnFarm.value}/barns`, { method: 'POST', body: JSON.stringify(data) });
      form.reset();
      try {
        await loadBarns();
      } catch (error) {
        alert(`Đã thêm chuồng, nhưng không tải được danh sách: ${error.message}`);
      }
    } catch (error) {
      alert(error.message);
    } finally {
      submit.disabled = false;
    }
  });
  await loadBarns();
}

async function renderFatteningBatches(container, { role, manager, offset = 0 }) {
  container.dataset.batchOffset = String(offset);
  const farms = await api('/fattening/farms');
  const includeArchived = role === 'admin' && container.dataset.includeArchived === 'true';
  const response = await api(`/fattening/batches?limit=100&offset=${offset}${includeArchived ? '&include_archived=1' : ''}`);
  const batches = response.rows;
  container.innerHTML = `
    ${manager ? `<div class="card"><h3>Tạo lứa Heo gột (ban đầu là nháp)</h3>
      <form id="batchCreateForm" class="form-grid">
        <label>Trại<select name="farm_id" required>${farms.map((farm) => `<option value="${farm.id}">${safeText(farm.name)}</option>`).join('')}</select></label>
        <label>Mã lứa (tự động)<input name="batch_code" required maxlength="80" readonly></label>
        <label>Chuồng<select name="barn_id" required><option value="">Chọn chuồng</option></select></label>
        <label>Ngày nhập<input name="arrival_date" type="date" required></label>
        <label>Số con nhập<input name="initial_count" type="number" min="1" step="1"></label>
        <label>Tổng kg tại chỗ mua<input name="purchase_weight_kg" type="text" inputmode="decimal" placeholder="Ví dụ: 2050,5"></label>
        <label>Tổng kg đầu vào tại trại<input name="farm_weight_kg" type="text" inputmode="decimal"></label>
        <label>Ghi chú<input name="note" maxlength="2000"></label>
        <button class="btn-sm primary" type="submit">Lưu nháp</button>
      </form><p class="hint">Mã lứa tự tạo theo ngày nhập + số chuồng (DDMMYYYYC{số chuồng}); không thể tạo lứa trùng ngày tại cùng chuồng. Hao hụt vận chuyển = kg tại chỗ mua − kg đầu vào tại trại. Chênh lệch âm được giữ nguyên và cần giải thích ở ghi chú.</p>
    </div>` : ''}
    <div class="card"><div class="toolbar"><h3>Danh sách lứa</h3><span class="hint">${response.total} lứa</span>${role === 'admin' ? `<label><input id="includeArchivedBatches" type="checkbox" ${includeArchived ? 'checked' : ''}> Hiện lứa đã lưu trữ</label>` : ''}</div>
      <div class="table-wrap"><table><thead><tr><th>Trại</th><th>Mã lứa</th><th>Ngày vào</th><th>Đầu vào (con)</th><th>Bán</th><th>Chết</th><th>Còn</th><th>Kg/Bao</th><th>Trạng thái</th><th></th></tr></thead>
      <tbody>${batches.length ? batches.map((batch) => `<tr>
        <td>${safeText(batch.farm_name)}</td><td>${safeText(batch.batch_code)}</td><td>${safeText(fatteningDate(batch.arrival_date))}</td>
        <td>${safeText(batch.initial_count ?? '—')}</td><td>${safeText(batch.sold_count)}</td><td>${safeText(batch.dead_count)}</td><td>${safeText(batch.remaining_count)}</td>
        <td>${batch.metrics_status === 'ready' ? safeText(fatteningNumber(batch.kg_per_bag)) : safeText(batch.metrics_status === 'unclosed' ? 'Chưa chốt' : 'Chưa đủ dữ liệu')}</td>
        <td>${safeText(batch.archived_at ? `Đã lưu trữ · ${fatteningStatus(batch.status)}` : fatteningStatus(batch.status))}</td><td><button class="btn-sm" data-open-batch="${batch.id}">Chi tiết</button>${role === 'admin' ? (batch.archived_at ? ` <button class="btn-sm" data-restore-batch="${batch.id}">Khôi phục</button>` : ` <button class="btn-sm" data-archive-batch="${batch.id}">Lưu trữ</button>`) : role === 'market_staff' ? ` <button class="btn-sm danger" data-delete-batch="${batch.id}">Xóa</button>` : ''}</td></tr>`).join('') : '<tr><td colspan="10">Chưa có lứa trong phạm vi được cấp.</td></tr>'}</tbody></table></div>
    </div><div class="toolbar" id="batchPager"><span class="hint">Hiển thị ${response.total ? offset + 1 : 0}–${Math.min(offset + response.rows.length, response.total)} / ${response.total}</span>
      <div><button class="btn-sm" id="batchPrev" ${offset <= 0 ? 'disabled' : ''}>Trang trước</button>
      <button class="btn-sm" id="batchNext" ${offset + response.rows.length >= response.total ? 'disabled' : ''}>Trang sau</button></div>
    </div><div id="batchDetail"></div>`;
  container.querySelector('#batchPrev').addEventListener('click', () => renderFatteningBatches(container, { role, manager, offset: Math.max(0, offset - 100) }));
  container.querySelector('#batchNext').addEventListener('click', () => renderFatteningBatches(container, { role, manager, offset: offset + 100 }));
  const archiveToggle = container.querySelector('#includeArchivedBatches');
  if (archiveToggle) archiveToggle.addEventListener('change', () => {
    container.dataset.includeArchived = String(archiveToggle.checked);
    renderFatteningBatches(container, { role, manager });
  });
  container.querySelectorAll('[data-archive-batch], [data-restore-batch]').forEach((button) => button.addEventListener('click', async () => {
    const restoring = button.hasAttribute('data-restore-batch');
    const id = button.dataset.restoreBatch || button.dataset.archiveBatch;
    if (!confirm(`${restoring ? 'Khôi phục' : 'Lưu trữ'} lứa này? Toàn bộ dữ liệu bán, cám và ghi nhận liên quan sẽ được giữ nguyên.`)) return;
    try {
      await api(`/fattening/batches/${id}/${restoring ? 'restore' : 'archive'}`, { method: 'POST' });
      await renderFatteningBatches(container, { role, manager });
    } catch (error) { alert(error.message); }
  }));
  container.querySelectorAll('[data-delete-batch]').forEach((button) => button.addEventListener('click', async () => {
    const batch = batches.find((item) => Number(item.id) === Number(button.dataset.deleteBatch));
    if (!confirm(`Xóa VĨNH VIỄN lứa "${batch.batch_code}" tại trại "${batch.farm_name}"? Toàn bộ dữ liệu bán, cám, thu chi, ghi chết và lịch sử đóng/mở của lứa sẽ bị xóa. Không thể khôi phục từ ứng dụng.`)) return;
    const confirmation = prompt(`Nhập chính xác mã lứa "${batch.batch_code}" để xác nhận xóa vĩnh viễn:`);
    if (confirmation === null) return;
    if (confirmation !== batch.batch_code) return alert('Mã lứa không khớp. Chưa xóa dữ liệu.');
    button.disabled = true;
    try {
      await api(`/fattening/batches/${batch.id}`, { method: 'DELETE', body: JSON.stringify({ expected_version: batch.version }) });
      await renderFatteningBatches(container, { role, manager, offset: batches.length === 1 ? Math.max(0, offset - 100) : offset });
    } catch (error) { alert(error.message); button.disabled = false; }
  }));
  if (manager && farms.length) {
    const form = container.querySelector('#batchCreateForm');
    const farmSelect = form.querySelector('[name="farm_id"]');
    const barnSelect = form.querySelector('[name="barn_id"]');
    const batchCode = form.querySelector('[name="batch_code"]');
    const arrivalDate = form.querySelector('[name="arrival_date"]');
    const updateBatchCode = () => {
      const option = barnSelect.selectedOptions[0];
      batchCode.value = fatteningBatchCodePreview(
        arrivalDate.value, option?.dataset.barnCode, option?.dataset.barnName,
      );
    };
    const loadFarmBarns = async () => {
      const barns = await api(`/fattening/farms/${farmSelect.value}/barns`);
      barnSelect.innerHTML = `<option value="">Chọn chuồng</option>${barns.filter((barn) => barn.status === 'active').map((barn) => `<option value="${barn.id}" data-barn-code="${safeText(barn.code)}" data-barn-name="${safeText(barn.name)}">${safeText(barn.code)} · ${safeText(barn.name)}</option>`).join('')}`;
      updateBatchCode();
    };
    farmSelect.addEventListener('change', async () => {
      try {
        await loadFarmBarns();
      } catch (error) {
        alert(error.message);
      }
    });
    await loadFarmBarns();
    arrivalDate.value = fatteningTodayIso();
    updateBatchCode();
    barnSelect.addEventListener('change', updateBatchCode);
    arrivalDate.addEventListener('change', updateBatchCode);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        await api('/fattening/batches', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
        await renderFatteningBatches(container, { role, manager });
      } catch (error) {
        alert(error.message);
        submit.disabled = false;
      }
    });
  } else if (manager && !farms.length) {
    container.querySelector('#batchCreateForm').outerHTML = '<p class="hint">Cần có trại đang hoạt động trong phạm vi của bạn trước khi tạo lứa.</p>';
  }
  container.querySelectorAll('[data-open-batch]').forEach((button) => button.addEventListener('click', () => openFatteningBatch(container, Number(button.dataset.openBatch), { role, manager })));
}

function fatteningFeedStockPanel(batch, canManageStock) {
  const stock = batch.feed_stock || { current: { bags: '0.000', kg: '0.000' }, receipts: [] };
  const active = stock.receipts.filter((receipt) => receipt.status === 'active');
  const cancelled = stock.receipts.filter((receipt) => receipt.status === 'cancelled');
  const stockValue = Number(stock.current.bags);
  const rows = (items, allowEdit) => items.map((receipt) => `<tr>
    <td>${safeText(fatteningDate(receipt.entry_date))}</td><td>${safeText(fatteningNumber(receipt.bags))}</td>
    <td>${safeText(fatteningNumber(receipt.bag_weight_kg))}</td><td>${safeText(receipt.brand || '—')}</td>
    <td>${safeText(receipt.status === 'cancelled'
      ? [receipt.note, `Đã hủy: ${receipt.cancellation_reason || ''}`].filter(Boolean).join(' · ')
      : receipt.note || '—')}</td>
    <td>${allowEdit ? `<button class="btn-sm" data-edit-feed-receipt="${receipt.id}">Sửa</button> <button class="btn-sm danger" data-cancel-feed-receipt="${receipt.id}">Hủy</button>` : ''}</td>
  </tr>`).join('');
  const table = (items, allowEdit) => `<div class="table-wrap"><table><thead><tr><th>Ngày nhập</th><th>Số bao</th><th>Kg/bao</th><th>Thương hiệu</th><th>Ghi chú / Lý do hủy</th><th></th></tr></thead><tbody>${rows(items, allowEdit)}</tbody></table></div>`;
  return `<section class="fattening-feed-stock">
    <h4>Tồn kho cám tổng trại · ${safeText(batch.farm_name || '')}</h4>
    <div class="stats-grid fattening-stock-grid">
      <div class="stat-card ${stockValue < 0 ? 'fattening-stock-negative' : ''}">
        <div class="stat-label">Tồn kho hiện tại</div>
        <div class="stat-value">${safeText(fatteningNumber(stock.current.bags))} bao</div>
        <div>${safeText(fatteningNumber(stock.current.kg))} kg · tính đến ${safeText(fatteningDate(stock.as_of_date))}</div>
      </div>
    </div>
    ${stockValue < 0 ? '<p class="msg">Tồn kho đang âm. Hãy bổ sung phiếu nhập cám đúng ngày để đối chiếu tổng kho với lượng cám các chuồng đã dùng.</p>' : ''}
    ${canManageStock ? `<form id="feedReceiptForm" class="form-grid feed-receipt-form">
      <label>Ngày nhập kho<input name="entry_date" type="date" required></label>
      <label>Số bao nhập<input name="bags" type="text" inputmode="decimal" required></label>
      <label>Kg/bao<input name="bag_weight_kg" type="text" inputmode="decimal" value="25" required></label>
      <label>Thương hiệu<input name="brand" maxlength="120"></label>
      <label>Ghi chú<input name="note" maxlength="1000"></label>
      <button class="btn-sm primary" type="submit">Lưu nhập kho</button><button class="btn-sm" type="button" id="cancelFeedReceiptEdit" hidden>Hủy sửa</button>
    </form>` : ''}
    <h5>Lịch sử nhập kho cám</h5>${active.length ? table(active, canManageStock) : '<p class="hint">Chưa có phiếu nhập cám tổng kho.</p>'}
    ${cancelled.length ? `<details><summary>Lịch sử phiếu nhập đã hủy</summary>${table(cancelled, false)}</details>` : ''}
  </section>`;
}

async function openFatteningBatch(container, id, { role, manager }) {
  const canManage = manager;
  const batch = await api(`/fattening/batches/${id}`);
  const box = container.querySelector('#batchDetail');
  const summary = batch.summary;
  const canManageStock = canManage && batch.farm_status === 'active';
  manager = manager && !batch.archived_at && batch.farm_status === 'active';
  const canWrite = manager && batch.status === 'active';
  const cancelled = (item) => item.status === 'cancelled';
  const activeFeedRecords = batch.feed_records.filter((item) => !cancelled(item));
  const refreshBatch = async () => {
    await renderFatteningBatches(container, { role, manager: canManage, offset: Number(container.dataset.batchOffset || 0) });
    await openFatteningBatch(container, id, { role, manager: canManage });
  };
  box.innerHTML = `
    <div class="card">
      <div class="toolbar"><h3>${safeText(batch.farm_name || '')} · Lứa ${safeText(batch.batch_code)}</h3><span class="badge ${safeText(batch.status === 'closed' ? 'approved' : batch.status === 'draft' ? 'pending' : 'approved')}">${safeText(batch.archived_at ? 'Đã lưu trữ · ' : '')}${safeText(fatteningStatus(batch.status))}</span>
        ${role === 'admin' ? `<button class="btn-sm" id="toggleBatchArchive">${batch.archived_at ? 'Khôi phục lứa' : 'Lưu trữ lứa'}</button>` : ''}</div>
      ${batch.archived_at ? '<p class="hint">Lứa đã lưu trữ; dữ liệu được giữ nguyên và không thể ghi nghiệp vụ mới.</p>' : ''}
      ${batch.farm_status !== 'active' ? '<p class="hint">Trại đã lưu trữ; không thể ghi nghiệp vụ mới cho lứa.</p>' : ''}
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-label">Kg tại chỗ mua</div><div class="stat-value">${safeText(fatteningNumber(batch.purchase_weight_kg))}</div></div>
        <div class="stat-card"><div class="stat-label">Kg tại trại</div><div class="stat-value">${safeText(fatteningNumber(batch.farm_weight_kg))}</div></div>
        <div class="stat-card"><div class="stat-label">Hao hụt vận chuyển (kg)</div><div class="stat-value">${safeText(fatteningNumber(summary.transport_loss_kg))}</div></div>
        <div class="stat-card"><div class="stat-label">Còn lại</div><div class="stat-value">${safeText(summary.remaining_count)}</div></div>
      </div>
      ${Number(summary.transport_loss_kg) < 0 ? `<p class="msg">Cảnh báo: kg tại trại lớn hơn kg tại chỗ mua. Kiểm tra phiếu cân và bổ sung ghi chú lứa trước khi xác nhận.</p>` : ''}
      ${manager && !batch.archived_at && batch.status === 'draft' ? `
        <form id="batchEditForm" class="form-grid">
          <label>Mã lứa<input name="batch_code" required value="${safeText(batch.batch_code)}"></label>
          <label>Ngày nhập<input name="arrival_date" type="date" value="${safeText(String(batch.arrival_date || '').slice(0, 10))}"></label>
          <label>Số con nhập<input name="initial_count" type="number" min="1" value="${safeText(batch.initial_count ?? '')}"></label>
          <label>Kg mua<input name="purchase_weight_kg" type="text" inputmode="decimal" value="${safeText(batch.purchase_weight_kg ?? '')}"></label>
          <label>Kg tại trại<input name="farm_weight_kg" type="text" inputmode="decimal" value="${safeText(batch.farm_weight_kg ?? '')}"></label>
          <label>Ghi chú<input name="note" value="${safeText(batch.note || '')}"></label>
          <button class="btn-sm" type="submit">Cập nhật nháp</button>
          <button class="btn-sm primary" type="button" id="confirmBatch">Xác nhận nhập</button>
        </form>` : ''}
      ${canWrite ? `
        <div class="form-grid transaction-forms">
          <form id="saleForm"><h4>Ghi đợt bán</h4>
            <label>Ngày bán<input name="sale_date" type="date" required></label>
            <label>Số con<input name="pig_count" type="number" min="1" required></label>
            <label>Tổng kg bán<input name="total_weight_kg" type="text" inputmode="decimal" required></label>
            <label>Ghi chú (ví dụ: heo bệnh, chết)<input name="note" maxlength="1000"></label><button class="btn-sm primary">Lưu đợt bán</button>
          </form>
          <form id="feedForm"><h4>Ghi lượng cám ăn trong ngày</h4>
            <label>Ngày ăn<input name="feed_date" type="date" required></label>
            <label>Số bao<input name="bags" type="text" inputmode="decimal" required></label>
            <label>Kg/bao<input name="bag_weight_kg" type="text" inputmode="decimal" value="25"></label>
            <label>Thương hiệu<input name="brand"></label><label>Ghi chú<input name="note"></label>
            <button class="btn-sm primary">Lưu lượng cám trong ngày</button>
          </form>
        </div>` : ''}
      ${canWrite ? `
        <div class="close-batch-form">
          <label><input id="feedConfirmed" type="checkbox"> Tôi xác nhận đã kiểm tra và ghi đủ lượng cám.</label>
          <label>Ghi chú đóng lứa (bắt buộc nếu chưa có lượng cám)<input id="closeNote" maxlength="2000"></label>
          <button id="closeBatch" class="btn-sm primary">Đóng lứa</button>
        </div>` : ''}
      ${role === 'admin' && manager && batch.status === 'closed' ? `<button id="reopenBatch" class="btn-sm">Mở lại lứa</button>` : ''}
      <h4>Tóm tắt</h4>${fatteningBatchSummary(batch, summary)}
      ${summary.mixed_bag_sizes ? '<p class="msg">Lứa có nhiều quy cách bao cám; cần lưu ý khi so sánh chỉ số Kg/Bao.</p>' : ''}
      <h4>Các đợt bán</h4>${fatteningHistoryTable(batch.sales.filter((item) => !cancelled(item)), 'sale', canWrite)}
      ${batch.sales.some(cancelled) ? `<details><summary>Lịch sử đợt bán đã hủy</summary>${fatteningHistoryTable(batch.sales.filter(cancelled), 'sale', false)}</details>` : ''}
      ${fatteningFeedStockPanel(batch, canManageStock)}
      <h4>Cám phát sinh theo lứa</h4>${fatteningHistoryTable(activeFeedRecords, 'feed', canWrite, batch.feed_stock?.daily_balances)}
      ${batch.mortalities.length ? `<details><summary>Ghi nhận chết trước đây</summary><p class="hint">Các bản ghi cũ vẫn được tính vào tồn đàn; đợt bán heo bệnh, chết mới ghi ở mục bán.</p>${fatteningHistoryTable(batch.mortalities, 'death', canWrite)}</details>` : ''}
      <details><summary>Lịch sử đóng/mở</summary><p>Đóng bởi #${safeText(batch.closed_by || '—')} lúc ${safeText(formatTimestamp(batch.closed_at))}</p><p>${safeText(batch.closed_note || '')}</p>
        ${(batch.reopen_logs || []).map((entry) => `<p>Mở lại bởi ${safeText(entry.actor_name || '—')} lúc ${safeText(formatTimestamp(entry.created_at))}: ${safeText(entry.reason)}</p>`).join('')}
      </details>
    </div>`;
  box.querySelectorAll('input[type="date"]').forEach((input) => { if (!input.value) input.value = fatteningTodayIso(); });
  if (role === 'admin') box.querySelector('#toggleBatchArchive').addEventListener('click', async () => {
    const restoring = Boolean(batch.archived_at);
    if (!confirm(`${restoring ? 'Khôi phục' : 'Lưu trữ'} lứa này? Toàn bộ dữ liệu liên quan sẽ được giữ nguyên.`)) return;
    try {
      await api(`/fattening/batches/${id}/${restoring ? 'restore' : 'archive'}`, { method: 'POST' });
      await renderFatteningBatches(container, { role, manager: role === 'admin' || role === 'market_staff' });
    } catch (error) { alert(error.message); }
  });
  if (manager && !batch.archived_at && batch.status === 'draft') {
    box.querySelector('#batchEditForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.currentTarget).entries());
      data.expected_version = batch.version;
      try { await api(`/fattening/batches/${id}`, { method: 'PATCH', body: JSON.stringify(data) }); await refreshBatch(); }
      catch (error) { alert(error.message); }
    });
    box.querySelector('#confirmBatch').addEventListener('click', async () => {
      if (Number(summary.transport_loss_kg) < 0 && !batch.note) return alert('Ghi chú lý do chênh lệch kg âm trước khi xác nhận lứa.');
      try {
        const updated = await api(`/fattening/batches/${id}/confirm`, { method: 'POST', body: JSON.stringify({ expected_version: batch.version }) });
        await refreshBatch();
      } catch (error) { alert(error.message); }
    });
  }
  if (canWrite) {
    const submitRecord = (selector, endpoint, normalize = (data) => data) => {
      box.querySelector(selector).addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const button = form.querySelector('button[type="submit"],button:not([type])');
        if (button) button.disabled = true;
        try {
          const data = normalize(Object.fromEntries(new FormData(form).entries()));
          await api(endpoint, { method: 'POST', body: JSON.stringify(data) });
          await refreshBatch();
        } catch (error) { alert(error.message); if (button) button.disabled = false; }
      });
    };
    submitRecord('#saleForm', `/fattening/batches/${id}/sales`);
    submitRecord('#feedForm', `/fattening/batches/${id}/feed`, (data) => ({
      ...data, from_date: data.feed_date, to_date: data.feed_date,
    }));
    box.querySelector('#closeBatch').addEventListener('click', async () => {
      try {
        await api(`/fattening/batches/${id}/close`, { method: 'POST', body: JSON.stringify({
          expected_version: batch.version, feed_confirmed: box.querySelector('#feedConfirmed').checked,
          note: box.querySelector('#closeNote').value,
        }) });
        await refreshBatch();
      } catch (error) { alert(error.message); }
    });
  }
  if (role === 'admin' && manager && batch.status === 'closed') box.querySelector('#reopenBatch').addEventListener('click', async () => {
    const reason = prompt('Lý do mở lại lứa:');
    if (!reason) return;
    try {
      await api(`/fattening/batches/${id}/reopen`, { method: 'POST', body: JSON.stringify({ reason }) });
      await refreshBatch();
    } catch (error) { alert(error.message); }
  });
  if (canManageStock) {
    const form = box.querySelector('#feedReceiptForm');
    let editingReceiptId = null;
    const setReceiptForm = (receipt = null) => {
      editingReceiptId = receipt?.id || null;
      form.reset();
      form.elements.namedItem('entry_date').value = receipt ? String(receipt.entry_date).slice(0, 10) : fatteningTodayIso();
      form.elements.namedItem('bags').value = receipt?.bags || '';
      form.elements.namedItem('bag_weight_kg').value = receipt?.bag_weight_kg || '25';
      form.elements.namedItem('brand').value = receipt?.brand || '';
      form.elements.namedItem('note').value = receipt?.note || '';
      box.querySelector('#cancelFeedReceiptEdit').hidden = !receipt;
      form.querySelector('[type="submit"]').textContent = receipt ? 'Cập nhật phiếu nhập' : 'Lưu nhập kho';
    };
    setReceiptForm();
    box.querySelector('#cancelFeedReceiptEdit').addEventListener('click', () => setReceiptForm());
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      const currentReceipt = batch.feed_stock.receipts.find((row) => row.id === editingReceiptId);
      const data = Object.fromEntries(new FormData(form).entries());
      if (currentReceipt) data.expected_version = currentReceipt.version;
      submit.disabled = true;
      try {
        await api(currentReceipt ? `/fattening/feed-receipts/${currentReceipt.id}` : `/fattening/farms/${batch.farm_id}/feed-stock`, {
          method: currentReceipt ? 'PATCH' : 'POST',
          body: JSON.stringify(data),
        });
        await refreshBatch();
      } catch (error) { alert(error.message); submit.disabled = false; }
    });
    box.querySelectorAll('[data-edit-feed-receipt]').forEach((button) => button.addEventListener('click', () => {
      const receipt = batch.feed_stock.receipts.find((row) => row.id === Number(button.dataset.editFeedReceipt));
      if (receipt) setReceiptForm(receipt);
    }));
    box.querySelectorAll('[data-cancel-feed-receipt]').forEach((button) => button.addEventListener('click', async () => {
      const receipt = batch.feed_stock.receipts.find((row) => row.id === Number(button.dataset.cancelFeedReceipt));
      if (!receipt) return;
      const reason = prompt('Lý do hủy phiếu nhập cám:');
      if (!reason) return;
      button.disabled = true;
      try {
        await api(`/fattening/feed-receipts/${receipt.id}/cancel`, {
          method: 'POST', body: JSON.stringify({ reason, expected_version: receipt.version }),
        });
        await refreshBatch();
      } catch (error) { alert(error.message); button.disabled = false; }
    }));
  }
  box.querySelectorAll('[data-cancel-record]').forEach((button) => button.addEventListener('click', async () => {
    const reason = prompt('Lý do hủy bản ghi:');
    if (!reason) return;
    const type = button.dataset.cancelRecord;
    const path = type === 'sale' ? 'sales' : type === 'feed' ? 'feed' : 'mortalities';
    const version = Number(button.dataset.version);
    try {
      await api(`/fattening/${path}/${button.dataset.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason, expected_version: version }) });
      await refreshBatch();
    } catch (error) { alert(error.message); }
  }));
  box.querySelectorAll('[data-edit-sale]').forEach((button) => button.addEventListener('click', async () => {
    const sale = batch.sales.find((item) => item.id === Number(button.dataset.editSale));
    const saleDate = prompt('Ngày bán (yyyy-mm-dd hoặc dd/mm/yyyy):', fatteningDate(sale.sale_date));
    if (saleDate === null) return;
    const pigCount = prompt('Số con bán:', sale.pig_count);
    if (pigCount === null) return;
    const totalWeight = prompt('Tổng trọng lượng (kg):', sale.total_weight_kg);
    if (totalWeight === null) return;
    const note = prompt('Ghi chú:', sale.note || '');
    if (note === null) return;
    try {
      await api(`/fattening/sales/${sale.id}`, { method: 'PATCH', body: JSON.stringify({
        expected_version: Number(button.dataset.version), sale_date: saleDate,
        pig_count: pigCount, total_weight_kg: totalWeight, note,
      }) });
      await refreshBatch();
    } catch (error) { alert(error.message); }
  }));
}

function fatteningHistoryTable(rows, type, allowCancel, feedStockByDate = {}) {
  const activeRows = rows || [];
  if (!activeRows.length) return '<p class="hint">Chưa có bản ghi.</p>';
  const header = type === 'sale' ? '<th>Ngày bán</th><th>Số con</th><th>Tổng kg</th>' :
    type === 'feed' ? '<th>Từ ngày</th><th>Đến ngày</th><th>Số bao</th><th>Kg/bao</th><th>Thương hiệu</th><th>Tồn kho cám tổng trại</th>' :
      '<th>Ngày chết</th><th>Số con</th>';
  const noteHeader = type === 'feed' ? '' : '<th>Ghi chú/Trạng thái</th>';
  return `<div class="table-wrap"><table><thead><tr>${header}${noteHeader}${allowCancel ? '<th></th>' : ''}</tr></thead><tbody>
    ${activeRows.map((row) => {
      const values = type === 'sale' ? [fatteningDate(row.sale_date), row.pig_count, fatteningNumber(row.total_weight_kg)] :
        type === 'feed' ? [fatteningDate(row.from_date), fatteningDate(row.to_date), fatteningNumber(row.bags), fatteningNumber(row.bag_weight_kg), row.brand || ''] :
          [fatteningDate(row.death_date), row.pig_count];
      const stock = type === 'feed' ? feedStockByDate[String(row.from_date).slice(0, 10)] : null;
      const balanceCell = type === 'feed'
        ? `<td class="${stock && Number(stock.bags) < 0 ? 'fattening-stock-cell-negative' : ''}">${stock ? `${safeText(fatteningNumber(stock.bags))} bao (${safeText(fatteningNumber(stock.kg))} kg)` : '—'}</td>`
        : '';
      return `<tr class="${row.status === 'cancelled' ? 'cancelled-row' : ''}">${values.map((value) => `<td>${safeText(value)}</td>`).join('')}
        ${balanceCell}${noteHeader ? `<td>${safeText(row.status === 'cancelled' ? `Đã hủy: ${row.cancellation_reason || ''}` : row.note || '')}</td>` : ''}
        ${allowCancel && row.status === 'active' ? `<td>${type === 'sale' ? `<button class="btn-sm" data-edit-sale="${row.id}" data-version="${row.version}">Sửa</button>` : ''} <button class="btn-sm danger" data-cancel-record="${type}" data-id="${row.id}" data-version="${row.version}">Hủy</button></td>` : allowCancel ? '<td></td>' : ''}</tr>`;
    }).join('')}
  </tbody></table></div>`;
}

async function renderFatteningReport(container, { admin }) {
  const [farms, owners, marketStaff] = await Promise.all([
    api('/fattening/farms'), api('/fattening/owners'),
    admin ? api('/users?role=market_staff&status=approved') : Promise.resolve([]),
  ]);
  container.innerHTML = `
    <div class="card"><h3>Báo cáo Heo gột</h3>
      <form id="reportFilter" class="form-grid">
        <label>Trại<select name="farm_id"><option value="">Tất cả trại được phép</option>${farms.map((farm) => `<option value="${farm.id}">${safeText(farm.name)}</option>`).join('')}</select></label>
        <label>Chủ trại<select name="owner_id"><option value="">Tất cả</option>${owners.map((owner) => `<option value="${owner.id}">${safeText(owner.full_name)}</option>`).join('')}</select></label>
        ${admin ? `<label>Nhân viên thị trường<select name="market_staff_id"><option value="">Tất cả</option>${marketStaff.map((user) => `<option value="${user.id}">${safeText(user.full_name || user.username)}</option>`).join('')}</select></label>` : ''}
        <label>Mã lứa<input name="batch_code"></label>
        <label>Trạng thái<select name="status"><option value="">Tất cả</option><option value="draft">Nháp</option><option value="active">Đang nuôi</option><option value="closed">Đã đóng</option></select></label>
        <label>Lọc ngày theo<select name="date_type"><option value="arrival">Ngày nhập</option><option value="sale">Ngày bán</option></select></label>
        <label>Từ ngày<input name="from" type="date"></label><label>Đến ngày<input name="to" type="date"></label>
        <button class="btn-sm primary" type="submit">Lọc báo cáo</button>
        <button class="btn-sm" type="button" id="exportFattening">Xuất Excel</button>
      </form>
      <p class="hint">Lứa chưa đóng hiển thị “Chưa chốt”. Lứa đóng nhưng không có dữ liệu cám hợp lệ hiển thị “Chưa đủ dữ liệu”. Chỉ số âm được giữ nguyên.</p>
      <p class="hint">Báo cáo và Excel ẩn lứa đã lưu trữ hoặc thuộc trại, chuồng đã lưu trữ. Dữ liệu sẽ xuất hiện lại sau khi khôi phục.</p>
    </div><div class="card"><div class="table-wrap"><table><thead><tr>
      <th>Trại / Chủ trại</th><th>Phụ trách</th><th>Mã lứa</th><th>Ngày vào</th><th>Số con vào</th><th>Kg mua</th><th>Kg tại trại</th><th>Hao hụt kg</th><th>Bán đầu/cuối</th><th>Đã bán</th><th>Chết</th><th>Còn</th><th>Tổng kg bán</th><th>Tăng trọng ròng</th><th>Bao cám</th><th>Kg/Bao</th><th>Trạng thái</th>
      </tr></thead><tbody id="reportRows"></tbody></table></div><p id="reportTotal" class="hint"></p>
      <div class="toolbar"><button class="btn-sm" id="reportPrev" disabled>Trang trước</button><button class="btn-sm" id="reportNext" disabled>Trang sau</button></div></div>`;
  const form = container.querySelector('#reportFilter');
  const getQuery = () => new URLSearchParams([...new FormData(form).entries()].filter(([, value]) => value !== ''));
  const load = async (offset = 0) => {
    const query = getQuery();
    query.set('limit', '100');
    query.set('offset', String(offset));
    const result = await api(`/fattening/report?${query}`);
    container.querySelector('#reportTotal').textContent = `Hiển thị ${result.total ? offset + 1 : 0}–${Math.min(offset + result.rows.length, result.total)} / ${result.total} lứa`;
    container.querySelector('#reportPrev').disabled = offset <= 0;
    container.querySelector('#reportNext').disabled = offset + result.rows.length >= result.total;
    container.querySelector('#reportPrev').onclick = () => load(Math.max(0, offset - result.limit));
    container.querySelector('#reportNext').onclick = () => load(offset + result.limit);
    container.querySelector('#reportRows').innerHTML = result.rows.length ? result.rows.map((row) => {
      const ready = row.metrics_status === 'ready';
      const metric = ready ? fatteningNumber(row.net_growth_kg) : row.metrics_status === 'unclosed' ? 'Chưa chốt' : 'Chưa đủ dữ liệu';
      const kgPerBag = ready ? fatteningNumber(row.kg_per_bag) : metric;
      return `<tr><td>${safeText(row.farm_name)} / ${safeText(row.owner_name || '—')}</td><td>${safeText(row.market_staff_name || '—')}</td>
        <td>${safeText(row.batch_code)}</td><td>${safeText(fatteningDate(row.arrival_date))}</td><td>${safeText(row.initial_count ?? '—')}</td>
        <td>${safeText(fatteningNumber(row.purchase_weight_kg))}</td><td>${safeText(fatteningNumber(row.farm_weight_kg))}</td><td>${safeText(fatteningNumber(row.transport_loss_kg))}</td>
        <td>${safeText(fatteningDate(row.first_sale_date))} / ${safeText(fatteningDate(row.last_sale_date))}</td><td>${safeText(row.sold_count)}</td><td>${safeText(row.dead_count)}</td><td>${safeText(row.remaining_count)}</td>
        <td>${safeText(fatteningNumber(row.total_sold_weight_kg))}</td><td>${safeText(metric)}${row.includes_mortality ? '<small> (có hao hụt đàn)</small>' : ''}${row.summary.mixed_bag_sizes ? '<small> (khác quy cách bao)</small>' : ''}</td>
        <td>${safeText(fatteningNumber(row.feed_bags))}</td><td>${safeText(kgPerBag)}</td><td>${safeText(fatteningStatus(row.status))}</td></tr>`;
    }).join('') : '<tr><td colspan="17">Không có dữ liệu trong bộ lọc/phạm vi quyền này.</td></tr>';
  };
  form.addEventListener('submit', async (event) => { event.preventDefault(); try { await load(0); } catch (error) { alert(error.message); } });
  container.querySelector('#exportFattening').addEventListener('click', async () => {
    try {
      const response = await fetch(`/api/fattening/report/export?${getQuery()}`, { headers: { Authorization: `Bearer ${state.token}` } });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || 'Không thể xuất báo cáo');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `bao-cao-heo-got-${new Date().toISOString().slice(0, 10)}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) { alert(error.message); }
  });
  await load();
}

async function renderFatteningPermissions(container) {
  const [farms, users] = await Promise.all([api('/fattening/farms'), api('/users?role=viewer')]);
  container.innerHTML = `<div class="card"><h3>Cấp quyền xem báo cáo Heo gột</h3>
    <p class="hint">Người xem chưa được cấp quyền mặc định. Quyền ở đây chỉ áp dụng cho phân hệ Heo gột.</p>
    <div class="table-wrap"><table><thead><tr><th>Trại</th><th>Người xem</th><th>Cho phép xem và xuất</th></tr></thead><tbody id="permissionRows"></tbody></table></div></div>`;
  const rows = container.querySelector('#permissionRows');
  const matrix = [];
  for (const farm of farms) {
    const permissions = await api(`/fattening/permissions?farm_id=${farm.id}`);
    for (const user of users) {
      const grant = permissions.find((item) => item.user_id === user.id);
      matrix.push({ farm, user, granted: Boolean(grant?.granted) });
    }
  }
  rows.innerHTML = matrix.length ? matrix.map(({ farm, user, granted }) => `<tr>
    <td>${safeText(farm.name)}</td><td>${safeText(user.full_name || user.username)}</td>
    <td><input type="checkbox" data-permission-user="${user.id}" data-permission-farm="${farm.id}" ${granted ? 'checked' : ''} aria-label="Cấp quyền cho ${safeText(user.username)} tại ${safeText(farm.name)}"></td></tr>`).join('')
    : '<tr><td colspan="3">Cần có trại và tài khoản người xem trước khi cấp quyền.</td></tr>';
  rows.querySelectorAll('[data-permission-user]').forEach((input) => input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      await api(`/fattening/permissions/${input.dataset.permissionUser}/${input.dataset.permissionFarm}`, {
        method: 'PUT', body: JSON.stringify({ granted: input.checked }),
      });
    } catch (error) {
      input.checked = !input.checked;
      alert(error.message);
    } finally { input.disabled = false; }
  }));
}
