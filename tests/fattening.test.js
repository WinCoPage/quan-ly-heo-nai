const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isoDate, decimal, calculateFeedStock, summarizeBatch, validateStockTimeline, fatteningBatchCode,
} = require('../utils/fattening');

test('fattening batch code combines ddmmyyyy with the barn number without separators', () => {
  assert.equal(fatteningBatchCode('2026-12-03', 'C5', 'Chuồng 5'), '03122026C5');
  assert.equal(fatteningBatchCode('2026-12-01', 'C4 lương phong', 'Chuồng 4 lương phong'), '01122026C4');
  assert.equal(fatteningBatchCode('03/12/2026', '5', 'Chuồng 5'), '03122026C5');
  assert.throws(() => fatteningBatchCode('2026-12-03', 'C', 'Chuồng'), /Không xác định được số chuồng/);
});

test('farm feed stock subtracts daily consumption from receipts across batches', () => {
  const result = calculateFeedStock([
    { entry_date: '2026-08-11', bags: '100', bag_weight_kg: '25', status: 'active' },
    { entry_date: '2026-08-12', bags: '20', bag_weight_kg: '25', status: 'active' },
    { entry_date: '2026-08-12', bags: '500', bag_weight_kg: '25', status: 'cancelled' },
  ], [
    { from_date: '2026-08-11', to_date: '2026-08-12', bags: '20', bag_weight_kg: '25', status: 'active' },
    { from_date: '2026-08-11', bags: '30', bag_weight_kg: '25', status: 'active' },
    { from_date: '2026-08-12', bags: '25', bag_weight_kg: '25', status: 'active' },
    { from_date: '2026-08-12', bags: '100', bag_weight_kg: '25', status: 'cancelled' },
  ], '2026-08-12');
  assert.deepEqual(result.daily_balances['2026-08-11'], { bags: '50.000', kg: '1250.000' });
  assert.deepEqual(result.daily_balances['2026-08-12'], { bags: '45.000', kg: '1125.000' });
  assert.deepEqual(result.current, { bags: '45.000', kg: '1125.000' });
});

test('farm feed stock allows negative history and converts mixed bag weights to kilograms', () => {
  const result = calculateFeedStock([
    { entry_date: '2026-08-11', bags: '5', bag_weight_kg: '20', status: 'active' },
  ], [
    { from_date: '2026-08-11', bags: '6.5', bag_weight_kg: '25', status: 'active' },
  ], '2026-08-11');
  assert.deepEqual(result.current, { bags: '-1.500', kg: '-62.500' });
});

test('standard closed-lot figures use total sold weight and total feed bags', () => {
  const result = summarizeBatch({
    status: 'closed',
    arrival_date: '2026-01-01',
    initial_count: 20,
    purchase_weight_kg: '2050',
    farm_weight_kg: '2000',
  }, [
    { sale_date: '2026-02-01', pig_count: 10, total_weight_kg: '1180' },
    { sale_date: '2026-03-01', pig_count: 10, total_weight_kg: '1220' },
  ], [
    { bags: '50', bag_weight_kg: '25' },
  ], []);
  assert.equal(result.transport_loss_kg, '50.000');
  assert.equal(result.total_sold_weight_kg, '2400.000');
  assert.equal(result.net_growth_kg, '400.000');
  assert.equal(result.feed_bags, '50.000');
  assert.equal(result.kg_per_bag, '8.00');
  assert.equal(result.remaining_count, 0);
  assert.equal(result.metrics_status, 'ready');
});

test('unfinished and no-feed lots never publish final growth metrics', () => {
  const input = {
    arrival_date: '2026-01-01',
    initial_count: 2,
    purchase_weight_kg: '200',
    farm_weight_kg: '210',
  };
  const unfinished = summarizeBatch({ ...input, status: 'active' }, [
    { sale_date: '2026-02-01', pig_count: 1, total_weight_kg: '100' },
  ], [{ bags: '1', bag_weight_kg: '25' }], []);
  assert.equal(unfinished.transport_loss_kg, '-10.000');
  assert.equal(unfinished.net_growth_kg, null);
  assert.equal(unfinished.kg_per_bag, null);
  assert.equal(unfinished.metrics_status, 'unclosed');

  const closedNoFeed = summarizeBatch({ ...input, status: 'closed' }, [
    { sale_date: '2026-02-01', pig_count: 2, total_weight_kg: '190' },
  ], [], []);
  assert.equal(closedNoFeed.metrics_status, 'insufficient_feed');
  assert.equal(closedNoFeed.net_growth_kg, null);
  assert.equal(closedNoFeed.kg_per_bag, null);
});

test('cancelled entries do not change totals and mortality remains disclosed', () => {
  const result = summarizeBatch({
    status: 'closed',
    arrival_date: '2026-01-01',
    initial_count: 3,
    purchase_weight_kg: '300',
    farm_weight_kg: '290',
  }, [
    { sale_date: '2026-02-01', pig_count: 2, total_weight_kg: '320', status: 'active' },
    { sale_date: '2026-02-02', pig_count: 1, total_weight_kg: '150', status: 'cancelled' },
  ], [
    { bags: '2', bag_weight_kg: '25', status: 'active' },
    { bags: '10', bag_weight_kg: '25', status: 'cancelled' },
  ], [{ pig_count: 1, status: 'active' }]);
  assert.equal(result.sold_count, 2);
  assert.equal(result.dead_count, 1);
  assert.equal(result.remaining_count, 0);
  assert.equal(result.total_sold_weight_kg, '320.000');
  assert.equal(result.includes_mortality, true);
});

test('growth remains negative when a closed lot has net weight loss', () => {
  const result = summarizeBatch({
    status: 'closed',
    arrival_date: '2026-01-01',
    initial_count: 2,
    purchase_weight_kg: '220',
    farm_weight_kg: '225',
  }, [{ sale_date: '2026-03-01', pig_count: 2, total_weight_kg: '200' }], [
    { bags: '2', bag_weight_kg: '25' },
    { bags: '1', bag_weight_kg: '20' },
  ], []);
  assert.equal(result.net_growth_kg, '-25.000');
  assert.equal(result.kg_per_bag, '-8.33');
  assert.equal(result.mixed_bag_sizes, true);
});

test('dates and decimal values reject impossible dates and ambiguous thousands separators', () => {
  assert.throws(() => isoDate('31/02/2026', 'Ngày'), /không phải ngày hợp lệ/);
  assert.equal(isoDate('13/11/2026', 'Ngày'), '2026-11-13');
  assert.equal(decimal('1,25', 'Cám'), '1.25');
  assert.throws(() => decimal('1.234,56', 'Cám'), /không dùng dấu phân tách hàng nghìn/);
  assert.throws(() => decimal(1.23456, 'Kg'), /tối đa 3 chữ số thập phân/);
});

test('stock is validated in date order, not just by lifetime totals', () => {
  assert.equal(validateStockTimeline(20, [
    { date: '2026-02-01', count: 10 },
    { date: '2026-03-01', count: 10 },
  ]), 0);
  assert.throws(() => validateStockTimeline(10, [
    { date: '2026-02-01', count: 8 },
    { date: '2026-01-01', count: 3 },
  ]), /vượt tồn đàn/);
});
