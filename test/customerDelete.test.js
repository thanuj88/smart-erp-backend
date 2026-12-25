const harness = require('./helpers/dynamoTestTable');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

let ready = false;
let admin;
let server;
let baseUrl;
let customerService;
let tokenService;

const TENANT = 15;

before(async () => {
  ready = await harness.isReachable();
  if (!ready) return;
  admin = await harness.createTable();
  customerService = require('../services/customerService');
  tokenService = require('../services/tokenService');
  const customerRoutes = require('../routes/customers');
  await require('../services/permissionService').ensureSeeded();

  const app = express();
  app.use(express.json());
  app.use('/api/customers', customerRoutes);
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/customers`;
});

after(async () => {
  if (!ready) return;
  await new Promise((resolve) => server.close(resolve));
  await harness.dropTable(admin);
  require('../repositories/dynamodb/customerDynamoRepository').client.destroy();
});

const it = (name, fn) =>
  test(name, async (t) => {
    if (!ready) return t.skip('DynamoDB Local is not running');
    return fn(t);
  });

const tokenFor = (id, permissions, role = 'TENANT_ADMIN') =>
  tokenService.signAccessToken({ id, username: id, role, tenant_id: TENANT }, null, permissions);

it('a tenant admin can delete a customer and the record is gone', async () => {
  const created = await customerService.create(TENANT, {
    name: 'Delete Me',
    phone: '0771110099',
  });
  const res = await fetch(`${baseUrl}/${created.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokenFor('admin-del', ['users:manage'])}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(String(body.id), String(created.id));
  assert.equal(await customerService.getById(TENANT, created.id), null);
});

it('deleting an unknown customer is a 404', async () => {
  const res = await fetch(`${baseUrl}/missing-customer`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokenFor('admin-miss', ['users:manage'])}` },
  });
  assert.equal(res.status, 404);
});

it('a teller cannot delete a customer', async () => {
  const created = await customerService.create(TENANT, {
    name: 'Keep Me',
    phone: '0771110088',
  });
  const res = await fetch(`${baseUrl}/${created.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tokenFor('teller-del', ['sales:create'], 'TELLER')}` },
  });
  assert.equal(res.status, 403);
  assert.ok(await customerService.getById(TENANT, created.id));
});
