const { test, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const tokenService = require('../services/tokenService');
const permissionService = require('../services/permissionService');
const authDynamo = require('../repositories/dynamodb/authDynamoRepository');

let server;
let baseUrl;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/items', require('../routes/items'));
  app.use('/api/bookings', require('../routes/bookings'));
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  mock.restoreAll();
  mock.method(permissionService, 'getPermissionsForRole', async () => ['sales:create', 'inventory:view']);
});

after(async () => {
  mock.restoreAll();
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function token() {
  return tokenService.signAccessToken(
    { id: 'u1', username: 'user', email: 'user@shop.test', role: 'TELLER', tenant_id: 'shop-1' },
    null,
    []
  );
}

function meta(businessType, enabledModules = []) {
  mock.method(authDynamo, 'getTenantMeta', async () => ({ business_type: businessType, enabled_modules: enabledModules }));
}

async function get(path) {
  return fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token()}` } });
}

test('a booking tenant gets 403 on items unless inventory is enabled', async () => {
  meta('booking');
  const blocked = await get('/api/items');
  assert.equal(blocked.status, 403);

  meta('booking', ['inventory']);
  const opened = await get('/api/items');
  assert.notEqual(opened.status, 403);
});

test('a retail tenant gets 403 on booking routes', async () => {
  meta('retail');
  const blocked = await get('/api/bookings');
  assert.equal(blocked.status, 403);

  meta('booking');
  const opened = await get('/api/bookings');
  assert.notEqual(opened.status, 403);
});

test('a tenant with no type is treated as retail', async () => {
  mock.method(authDynamo, 'getTenantMeta', async () => null);
  const items = await get('/api/items');
  const bookings = await get('/api/bookings');
  assert.notEqual(items.status, 403);
  assert.equal(bookings.status, 403);
});
