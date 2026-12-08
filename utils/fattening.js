const { invalid } = require('./validation');

function isoDate(value, label) {
  if (typeof value !== 'string') invalid(`${label} không hợp lệ`);
  let year, month, day;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    [year, month, day] = value.split('-').map(Number);
  } else if (/^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(value)) {
    [day, month, year] = value.split(/[/-]/).map(Number);
  } else {
    invalid(`${label}: nhập ngày theo dạng dd/mm/yyyy`);
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    invalid(`${label} không phải ngày hợp lệ`);
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dateOnly(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function decimal(value, label, { min = 0, allowZero = false } = {}) {
  const textValue = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!/^\d+(?:[.,]\d{1,3})?$/.test(textValue)) {
    invalid(`${label} phải là số hợp lệ (tối đa 3 chữ số thập phân, không dùng dấu phân tách hàng nghìn)`);
  }
  const text = textValue.replace(',', '.');
  const number = Number(text);
  if (!Number.isFinite(number) || number < min || (!allowZero && number === 0)) invalid(`${label} không hợp lệ`);
  return text;
}

function positiveInteger(value, label, { allowZero = false } = {}) {
  const text = String(value);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < (allowZero ? 0 : 1)) {
    invalid(`${label} phải là số nguyên ${allowZero ? 'không âm' : 'dương'}`);
  }
  return Number(text);
}

function requiredText(value, label, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid(`${label} không được để trống`);
  return value.trim();
}

function fatteningBatchCode(arrivalDate, barnCode, barnName) {
  const date = isoDate(arrivalDate, 'Ngày nhập');
  const barnNumber = [barnCode, barnName]
    .map((value) => String(value || '').match(/(\d+)$/)?.[1])
    .find(Boolean);
  if (!barnNumber || Number(barnNumber) <= 0) invalid('Không xác định được số chuồng để tạo mã lứa');
  const [year, month, day] = date.split('-');
  return `${day}${month}${year}C${Number(barnNumber)}`;
}

function optionalText(value, label, max = 1000) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) invalid(`${label} không hợp lệ`);
  return value.trim() || null;
}

function scaled(value) {
  if (value == null || value === '') return null;
  const [whole, fraction = ''] = String(value).replace(',', '.').split('.');
  return BigInt(whole) * 1000n + BigInt((fraction + '000').slice(0, 3));
}

function formatScaled(value, places = 3) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 1000n;
  const fraction = String(absolute % 1000n).padStart(3, '0');
  return `${negative ? '-' : ''}${whole}${places ? `.${fraction.slice(0, places)}` : ''}`;
}

function roundRatio(numerator, denominator, multiplier = 100n) {
  if (denominator === 0n) return null;
  const negative = (numerator < 0n) !== (denominator < 0n);
  const top = (numerator < 0n ? -numerator : numerator) * multiplier;
  const bottom = denominator < 0n ? -denominator : denominator;
  const rounded = (top * 2n + bottom) / (bottom * 2n);
  return negative ? -rounded : rounded;
}

function formatHundredths(value) {
  if (value == null) return null;
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

function validateStockTimeline(initialCount, events) {
  const ordered = [...events].sort((a, b) => dateOnly(a.date).localeCompare(dateOnly(b.date)));
  let remaining = Number(initialCount);
  for (const event of ordered) {
    remaining -= Number(event.count);
    if (remaining < 0) invalid('Số bán/chết vượt tồn đàn tại thời điểm ghi nhận');
  }
  return remaining;
}

function calculateFeedStock(receipts, consumptions, asOfDate) {
  const events = new Map();
  const addEvent = (date, bags, bagWeight, direction) => {
    const key = dateOnly(date);
    if (!key) return;
    const event = events.get(key) || { bags: 0n, kg: 0n };
    const scaledBags = scaled(bags) * BigInt(direction);
    event.bags += scaledBags;
    const kg = (scaled(bags) * scaled(bagWeight) + 500n) / 1000n;
    event.kg += kg * BigInt(direction);
    events.set(key, event);
  };
  for (const receipt of receipts) {
    if (receipt.status === 'cancelled') continue;
    addEvent(receipt.entry_date, receipt.bags, receipt.bag_weight_kg || 25, 1);
  }
  for (const consumption of consumptions) {
    if (consumption.status === 'cancelled') continue;
    addEvent(consumption.from_date, consumption.bags, consumption.bag_weight_kg || 25, -1);
  }

  let bags = 0n;
  let kg = 0n;
  const dailyBalances = {};
  const dates = [...events.keys()].sort();
  for (const date of dates) {
    const event = events.get(date);
    bags += event.bags;
    kg += event.kg;
    dailyBalances[date] = { bags: formatScaled(bags), kg: formatScaled(kg) };
  }

  bags = 0n;
  kg = 0n;
  for (const date of dates) {
    if (date > asOfDate) break;
    const event = events.get(date);
    bags += event.bags;
    kg += event.kg;
  }
  return {
    as_of_date: asOfDate,
    current: { bags: formatScaled(bags), kg: formatScaled(kg) },
    daily_balances: dailyBalances,
  };
}

function summarizeBatch(batch, sales, feedRecords, mortalities) {
  sales = sales.filter((row) => row.status == null || row.status === 'active');
  feedRecords = feedRecords.filter((row) => row.status == null || row.status === 'active');
  mortalities = mortalities.filter((row) => row.status == null || row.status === 'active');
  const initialCount = Number(batch.initial_count || 0);
  const soldCount = sales.reduce((sum, row) => sum + Number(row.pig_count), 0);
  const deadCount = mortalities.reduce((sum, row) => sum + Number(row.pig_count), 0);
  const remainingCount = initialCount - soldCount - deadCount;
  const soldWeight = sales.reduce((sum, row) => sum + scaled(row.total_weight_kg), 0n);
  const farmWeight = scaled(batch.farm_weight_kg);
  const purchaseWeight = scaled(batch.purchase_weight_kg);
  const feedBags = feedRecords.reduce((sum, row) => sum + scaled(row.bags), 0n);
  const feedBagSizes = new Set(feedRecords.map((row) => String(scaled(row.bag_weight_kg))));
  const feedKgMicros = feedRecords.reduce((sum, row) => sum + scaled(row.bags) * scaled(row.bag_weight_kg), 0n);
  const feedKg = (feedKgMicros + 500n) / 1000n;
  const hasCompleteInput = batch.arrival_date && batch.initial_count != null && purchaseWeight != null && farmWeight != null;
  const growth = hasCompleteInput ? soldWeight - farmWeight : null;
  const loss = hasCompleteInput ? purchaseWeight - farmWeight : null;
  const reportable = batch.status === 'closed' && hasCompleteInput && feedBags > 0n;
  const earliestSale = sales.reduce((earliest, row) => !earliest || dateOnly(row.sale_date) < dateOnly(earliest) ? row.sale_date : earliest, null);
  const latestSale = sales.reduce((latest, row) => !latest || dateOnly(row.sale_date) > dateOnly(latest) ? row.sale_date : latest, null);
  return {
    initial_count: initialCount,
    sold_count: soldCount,
    dead_count: deadCount,
    remaining_count: remainingCount,
    purchase_weight_kg: purchaseWeight == null ? null : formatScaled(purchaseWeight),
    farm_weight_kg: farmWeight == null ? null : formatScaled(farmWeight),
    transport_loss_kg: loss == null ? null : formatScaled(loss),
    transport_loss_percent: loss == null || purchaseWeight == null ? null : formatHundredths(roundRatio(loss, purchaseWeight, 10000n)),
    first_sale_date: dateOnly(earliestSale),
    last_sale_date: dateOnly(latestSale),
    total_sold_weight_kg: formatScaled(soldWeight),
    net_growth_kg: reportable && growth != null ? formatScaled(growth) : null,
    feed_bags: formatScaled(feedBags),
    feed_kg: formatScaled(feedKg),
    mixed_bag_sizes: feedBagSizes.size > 1,
    kg_per_bag: reportable && growth != null ? formatHundredths(roundRatio(growth, feedBags)) : null,
    metrics_status: batch.status !== 'closed' ? 'unclosed' : reportable ? 'ready' : 'insufficient_feed',
    includes_mortality: deadCount > 0,
  };
}

module.exports = {
  isoDate,
  dateOnly,
  decimal,
  positiveInteger,
  requiredText,
  fatteningBatchCode,
  optionalText,
  scaled,
  formatScaled,
  validateStockTimeline,
  calculateFeedStock,
  summarizeBatch,
};
