const harness = require('./helpers/dynamoTestTable');
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const tokenService = require('../services/tokenService');
const permissionService = require('../services/permissionService');
const authDynamo = require('../repositories/dynamodb/authDynamoRepository');
const { BOM, cell, toCsv } = require('../utils/csv');
const { parseExportRange, zoneClock } = require('../utils/exportRange');

const PERMISSIONS = {
  TENANT_ADMIN: ['users:manage', 'reports:view', 'inventory:manage'],
  ACCOUNTANT: ['reports:view', 'sales:view', 'inventory:view'],
  INVENTORY: ['inventory:manage', 'inventory:view', 'sales:view'],
  STOCK_VIEWER: ['inventory:view'],
  TELLER: ['sales:create', 'sales:view'],
};
const SHOP = 'shop-export';

let ready = false;
let admin;
let server;
let baseUrl;
let plan = 'business';
let businessType = 'retail';

before(async () => {
  ready = await harness.isReachable();
  if (!ready) return;
  admin = await harness.createTable();

  mock.method(permissionService, 'getPermissionsForRole', async (role) => PERMISSIONS[role] || []);
  mock.method(authDynamo, 'getSubscriptionForTenant', async () => ({ plan_code: plan }));
  mock.method(authDynamo, 'getTenantMeta', async () => ({ business_type: businessType }));

  const products = require('../repositories/dynamodb/productDynamoRepository');
  const orders = require('../repositories/dynamodb/orderDynamoRepository');
  const expenses = require('../repositories/dynamodb/expenseDynamoRepository');
  const customers = require('../repositories/dynamodb/customerDynamoRepository');
  const plans = require('../repositories/dynamodb/installmentPlanDynamoRepository');
  const payments = require('../repositories/dynamodb/installmentPaymentDynamoRepository');

  await products.put(SHOP, 'p1', {
    name: '=HYPERLINK("http://evil","x")', quantity: 4, selling_price: 10, buying_price: 6, barcode: '0012345678905',
  });
  await orders.put(SHOP, 's1', {
    order_number: 'ORD000001', item_name: 'Rice', quantity: 2, price: 10, total: 20, buying_price: 6, profit: 8,
    sale_date: '2026-03-10T21:30:00.000Z', teller_name: 'Nimal', discount_amount: 1, discount_share: 1,
  });
  await orders.put(SHOP, 's2', {
    order_number: 'ORD000002', item_name: 'Old sale', quantity: 1, price: 5, total: 5,
    sale_date: '2025-01-01T10:00:00.000Z',
  });
  await expenses.put(SHOP, 'e1', { category: 'rent', amount: 100, expense_date: '2026-03-05', note: '@SUM(A1)' });
  await customers.put(SHOP, 'c1', { name: 'Ana', phone: '0771234567', createdAt: '2026-03-01T08:00:00.000Z' });
  await plans.put(SHOP, 'pl1', {
    order_number: 'ORD000003', customer_name: 'Ana', total_amount: 120, down_payment: 20, paid_amount: 30,
    total_with_interest: 100, status: 'active', createdAt: '2026-03-02T08:00:00.000Z',
  });
  await payments.put(SHOP, 'pay1', {
    installment_plan_id: 'pl1', amount_due: 50, amount_paid: 30, status: 'pending', due_date: '2026-04-02',
  });
  await payments.put(SHOP, 'pay2', {
    installment_plan_id: 'pl1', amount_due: 50, amount_paid: 0, status: 'pending', due_date: '2099-05-02',
  });

  const app = express();
  app.use('/api/exports', require('../routes/exports'));
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/exports`;
});

after(async () => {
  mock.restoreAll();
  if (!ready) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await harness.dropTable(admin);
});

const live = (name, fn) => test(name, async (t) => {
  if (!ready) return t.skip('DynamoDB Local is not running');
  plan = 'business';
  businessType = 'retail';
  return fn(t);
});

async function download(path, role = 'TENANT_ADMIN') {
  const token = tokenService.signAccessToken(
    { id: 'u1', username: 'user', email: 'user@shop.test', role, tenant_id: SHOP },
    null,
    []
  );
  const res = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes, text: bytes.toString('utf8') };
}

const MARCH = 'from=2026-03-01&to=2026-03-31';

test('cells that a spreadsheet would run are neutralised', () => {
  assert.equal(cell('=1+1'), '"\'=1+1"');
  assert.equal(cell('+cmd'), '"\'+cmd"');
  assert.equal(cell('-2+3'), '"\'-2+3"');
  assert.equal(cell('@SUM(A1)'), '"\'@SUM(A1)"');
  assert.equal(cell('  =1'), '"\'  =1"');
  assert.equal(cell('\t=1'), '"\'\t\'=1"');
  assert.equal(cell('ok; =1+1'), '"ok;\' =1+1"');
  assert.equal(cell('say "hi", bye'), '"say ""hi"", bye"');
});

test('numbers stay numbers and number-like text keeps its zeros', () => {
  assert.equal(cell(-12.5), '-12.5');
  assert.equal(cell(null), '');
  assert.equal(cell('0771234567'), '"\t0771234567"');
  assert.equal(cell('+94771234567'), '"\t+94771234567"');
  assert.equal(cell('4006381333931'), '"\t4006381333931"');
});

test('a file starts with a BOM and uses CRLF', () => {
  assert.equal(toCsv(['A'], [['x']]), `${BOM}"A"\r\n"x"\r\n`);
});

test('the date range is required, ordered and capped at 366 days', () => {
  assert.deepEqual(parseExportRange({ from: '2026-01-01', to: '2027-01-01' }), { from: '2026-01-01', to: '2027-01-01' });
  assert.throws(() => parseExportRange({ from: '2026-01-01', to: '2027-01-02' }), { status: 400 });
  assert.throws(() => parseExportRange({ from: '2026-02-02', to: '2026-02-01' }), { status: 400 });
  assert.throws(() => parseExportRange({ from: '2026-02-30', to: '2026-03-01' }), { status: 400 });
  assert.throws(() => parseExportRange({}), { status: 400 });
  assert.equal(parseExportRange({}, { required: false }), null);
  assert.throws(() => zoneClock('Not/AZone'), { status: 400 });
});

live('sales are filtered by the shop day and sent as a CSV attachment', async () => {
  const res = await download(`/sales?${MARCH}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /sales_2026-03-01_2026-03-31\.csv/);
  assert.deepEqual([...res.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(res.text, /"Unit cost","Profit"/);
  assert.match(res.text, /"2026-03-10 21:30","ORD000001"/);
  assert.doesNotMatch(res.text, /Old sale/);

  // 21:30 UTC on the 10th is already the 11th in Colombo.
  const local = await download('/sales?from=2026-03-11&to=2026-03-11&tz=Asia/Colombo');
  assert.match(local.text, /"2026-03-11 03:00","ORD000001"/);
});

live('each other dataset downloads', async () => {
  assert.match((await download(`/discounts?${MARCH}`)).text, /"ORD000001","Nimal"/);
  assert.equal((await download(`/refunds?${MARCH}`)).status, 200);
  assert.match((await download(`/expenses?${MARCH}`)).text, /"2026-03-05","Rent",100,"'@SUM\(A1\)"/);
  assert.match((await download('/customers')).text, /"Ana","\t0771234567"/);
  assert.match(
    (await download(`/installments?${MARCH}`)).text,
    // Outstanding is 70: 20 left on the overdue installment plus 50 not yet due.
    /"ORD000003","Ana",,,"active",120,20,,,100,,,30,70,"2026-04-02",1,20\r\n/
  );
  assert.match((await download('/stock')).text, /"'=HYPERLINK\(""http:\/\/evil"",""x""\)"/);
});

live('cost columns are left out for someone who may not see cost', async () => {
  const full = await download('/stock', 'INVENTORY');
  assert.match(full.text, /"Buying price","Stock cost"/);

  const limited = await download('/stock', 'STOCK_VIEWER');
  assert.equal(limited.status, 200);
  assert.doesNotMatch(limited.text, /Buying price|Stock cost/);
  assert.match(limited.text, /"Selling price"\r\n/);
});

live('tellers cannot export, and stock staff only export stock', async () => {
  for (const type of ['sales', 'discounts', 'refunds', 'expenses', 'customers', 'installments', 'stock']) {
    assert.equal((await download(`/${type}?${MARCH}`, 'TELLER')).status, 403, type);
  }
  assert.equal((await download(`/sales?${MARCH}`, 'INVENTORY')).status, 403);
  assert.equal((await download(`/sales?${MARCH}`, 'ACCOUNTANT')).status, 200);
});

live('the plan must include export', async () => {
  for (const code of ['trial', 'starter', undefined]) {
    plan = code;
    const res = await download(`/sales?${MARCH}`);
    assert.equal(res.status, 403, String(code));
    assert.equal(JSON.parse(res.text).feature, 'export');
  }
  plan = 'enterprise';
  assert.equal((await download(`/sales?${MARCH}`)).status, 200);
});

live('a shop without the module cannot export its data', async () => {
  businessType = 'booking';
  assert.equal((await download('/stock')).status, 403);
  assert.equal((await download(`/installments?${MARCH}`)).status, 403);
});

live('bad requests are refused', async () => {
  assert.equal((await download('/users')).status, 404);
  assert.equal((await download('/constructor')).status, 404);
  assert.equal((await download('/sales')).status, 400);
  assert.equal((await download('/sales?from=2024-01-01&to=2026-01-01')).status, 400);
});

live('rows past the first DynamoDB page are not dropped', async () => {
  const expenses = require('../repositories/dynamodb/expenseDynamoRepository');
  const note = 'x'.repeat(100 * 1024);
  for (let i = 0; i < 12; i += 1) {
    await expenses.put('shop-big', `big${i}`, { category: 'rent', amount: i + 1, expense_date: '2026-03-05', note });
  }
  assert.ok((await expenses.queryByTenant('shop-big')).length < 12);
  assert.equal((await expenses.queryByTenant('shop-big', { allPages: true })).length, 12);
});
