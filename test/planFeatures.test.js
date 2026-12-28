const { test, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const tokenService = require('../services/tokenService');
const permissionService = require('../services/permissionService');
const authDynamo = require('../repositories/dynamodb/authDynamoRepository');
const platformDynamo = require('../repositories/dynamodb/platformDynamoRepository');
const activityLogRepo = require('../repositories/dynamodb/activityLogDynamoRepository');
const expenseRepo = require('../repositories/dynamodb/expenseDynamoRepository');
const installmentPaymentService = require('../services/installmentPaymentService');
const expenseService = require('../services/expenseService');
const {
  resolvePlanFeatures,
  planHasFeature,
  featuresForTenant,
} = require('../services/planAccessService');
const { FEATURE_KEYS, sanitizeFeatures } = require('../config/features');
const planQuotaService = require('../services/planQuotaService');

let server;
let baseUrl;
let planRecord;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/activity-logs', require('../routes/activityLogs'));
  app.use('/api/expenses', require('../routes/expenses'));
  app.use('/api/promotions', require('../routes/promotions'));
  app.use('/api/installment-payments', require('../routes/installmentPayments'));
  app.use('/api/installment-settings', require('../routes/installmentSettings'));
  app.use('/api/sales', require('../routes/sales'));
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  mock.restoreAll();
  planRecord = { code: 'starter', features: [] };
  mock.method(permissionService, 'getPermissionsForRole', async (role) => {
    if (role === 'TENANT_ADMIN') {
      return ['users:manage', 'reports:view', 'sales:create', 'sales:view', 'settings:manage'];
    }
    if (role === 'TELLER') return ['sales:create', 'sales:view'];
    return [];
  });
  mock.method(authDynamo, 'getSubscriptionForTenant', async () => ({ plan_code: planRecord.code }));
  mock.method(authDynamo, 'getTenantMeta', async () => ({ business_type: 'retail' }));
  mock.method(platformDynamo, 'getPlanByCode', async () => planRecord);
  mock.method(activityLogRepo, 'list', async () => ({ items: [], nextCursor: null }));
  mock.method(expenseService, 'getAll', async () => []);
  mock.method(installmentPaymentService, 'getPending', async () => []);
});

after(async () => {
  mock.restoreAll();
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const token = (role = 'TENANT_ADMIN', tenantId = 'shop-1') =>
  tokenService.signAccessToken(
    { id: 'u1', username: 'user', email: 'admin@shop.test', role, tenant_id: tenantId },
    null,
    []
  );

const get = (path, role) =>
  fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token(role)}` } });

test('a plan without features allows every catalog key', () => {
  assert.deepEqual(resolvePlanFeatures({ code: 'trial' }), FEATURE_KEYS);
  assert.deepEqual(resolvePlanFeatures({ code: 'trial', features: [] }), FEATURE_KEYS);
  assert.equal(planHasFeature({ code: 'trial' }, 'installments'), true);
  assert.equal(planHasFeature({ code: 'starter', features: ['promotions'] }, 'installments'), false);
  assert.equal(planHasFeature({ code: 'starter', features: ['promotions'] }, 'promotions'), true);
});

test('sanitizeFeatures keeps catalog keys only', () => {
  assert.deepEqual(sanitizeFeatures(['promotions', 'nope', 'expenses']), ['promotions', 'expenses']);
  assert.deepEqual(sanitizeFeatures([]), []);
});

test('legacy plans still expose export from the plan code', async () => {
  planRecord = { code: 'business' };
  const keys = await featuresForTenant('shop-1');
  assert.ok(keys.includes('installments'));
  assert.ok(keys.includes('export'));

  planRecord = { code: 'starter' };
  const starter = await featuresForTenant('shop-1');
  assert.ok(starter.includes('installments'));
  assert.equal(starter.includes('export'), false);
});

test('a locked feature is refused with 403', async () => {
  planRecord = { code: 'starter', features: ['promotions'] };

  const expenses = await get('/api/expenses');
  assert.equal(expenses.status, 403);
  assert.equal((await expenses.json()).feature, 'expenses');

  const logs = await get('/api/activity-logs');
  assert.equal(logs.status, 403);
  assert.equal((await logs.json()).feature, 'activityLog');

  const settings = await get('/api/installment-settings');
  assert.equal(settings.status, 403);
  assert.equal((await settings.json()).feature, 'installments');
});

test('an unlocked feature still reaches the route', async () => {
  planRecord = { code: 'starter', features: ['expenses', 'activityLog'] };
  assert.equal((await get('/api/expenses')).status, 200);
  assert.equal((await get('/api/activity-logs')).status, 200);
});

test('a plan with no features list still allows existing routes', async () => {
  planRecord = { code: 'starter' };
  assert.equal((await get('/api/expenses')).status, 200);
  assert.equal((await get('/api/activity-logs')).status, 200);
});

test('payments on existing installments still work after a downgrade', async () => {
  planRecord = { code: 'starter', features: ['expenses'] };
  const pending = await get('/api/installment-payments/pending');
  assert.equal(pending.status, 200);

  const sale = await fetch(`${baseUrl}/api/sales/installment`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token('TELLER')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ lines: [{ itemId: 'p1', quantity: 1 }] }),
  });
  assert.equal(sale.status, 403);
  assert.equal((await sale.json()).feature, 'installments');
});

test('total users are enforced from max_users', async () => {
  mock.method(platformDynamo, 'getTenant', async () => ({ plan_code: 'starter' }));
  mock.method(platformDynamo, 'listPlans', async () => [{
    code: 'starter',
    name: 'Starter',
    max_users: 2,
    max_tellers: 10,
  }]);
  mock.method(authDynamo, 'getStaffUsers', async () => [{ id: '1', role: 'TELLER' }, { id: '2', role: 'TELLER' }]);

  await assert.rejects(
    () => planQuotaService.assertCanAddStaff('shop-1', 'TELLER'),
    (err) => err.statusCode === 403 && /2 user/.test(err.message)
  );
});
