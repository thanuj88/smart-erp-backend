const harness = require('./helpers/dynamoTestTable');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcryptjs');

let ready = false;
let admin;
let server;
let baseUrl;
let authBaseUrl;
let platformRepository;
let authRepository;
let tokenService;

before(async () => {
  ready = await harness.isReachable();
  if (!ready) return;
  admin = await harness.createTable();
  platformRepository = require('../repositories/factory').getPlatformRepository();
  authRepository = require('../repositories/factory').getAuthRepository();
  tokenService = require('../services/tokenService');
  const permissionService = require('../services/permissionService');
  permissionService.invalidateCache();
  await permissionService.ensureSeeded();

  const app = express();
  app.use(express.json());
  app.use('/api/platform', require('../routes/platform'));
  app.use('/api/auth', require('../routes/auth'));
  server = await new Promise((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/platform`;
  authBaseUrl = `http://127.0.0.1:${server.address().port}/api/auth`;
});

after(async () => {
  if (!ready) return;
  await new Promise((resolve) => server.close(resolve));
  await harness.dropTable(admin);
  require('../repositories/dynamodb/rbacDynamoRepository').client.destroy();
});

const tokenFor = (role, tenantId = 0) =>
  tokenService.signAccessToken({ id: 'platform-test', username: 'platform-test', role, tenant_id: tenantId }, null, []);

async function addTenant(id) {
  const { PutCommand } = require('@aws-sdk/lib-dynamodb');
  const { getDynamoClient } = require('../config/dynamodb');
  const { dynamodb } = require('../config/dataStore');
  const { tenantPk } = require('../utils/tenant');
  await getDynamoClient().send(
    new PutCommand({
      TableName: dynamodb.tableName,
      Item: {
        PK: tenantPk(id),
        SK: 'METADATA',
        entityType: 'TENANT',
        tenantId: String(id),
        name: `Tenant ${id}`,
        slug: `tenant-${id}`,
        status: 'active',
        business_type: 'retail',
      },
    })
  );
  await platformRepository._tenantRefPut(id, `Tenant ${id}`, `tenant-${id}`, 'active');
}

async function deleteRequest(id, token) {
  return fetch(`${baseUrl}/tenants/${id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
}

test('lets a platform admin delete and restore a tenant without losing its data or users', async (t) => {
  if (!ready) return t.skip('DynamoDB Local is not running');
  const tenantId = `${Date.now()}1`;
  await addTenant(tenantId);
  const staffEmail = `tenant-${tenantId}@test.local`;
  await authRepository.createStaffUser({
    tenantId,
    branchId: null,
    username: `tenant-${tenantId}`,
    email: staffEmail,
    hashedPassword: await bcrypt.hash('ValidPassword123', 4),
    role: 'TELLER',
    fullName: 'Tenant Staff',
    isActive: true,
  });

  const adminToken = tokenFor('SUPER_ADMIN');
  const response = await deleteRequest(tenantId, adminToken);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).tenant.status, 'deleted');
  assert.equal((await authRepository.getTenantMeta(tenantId)).status, 'deleted');
  assert.ok(await authRepository.findUserByUsernameOrEmail(staffEmail, tenantId));
  assert.equal((await platformRepository.listTenants()).some((tenant) => tenant.id === tenantId), false);

  const deletedListResponse = await fetch(`${baseUrl}/tenants?includeDeleted=true`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(deletedListResponse.status, 200);
  const deletedTenants = await deletedListResponse.json();
  assert.equal(deletedTenants.find((tenant) => tenant.id === tenantId)?.status, 'deleted');

  const loginResponse = await fetch(`${authBaseUrl}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: staffEmail, password: 'ValidPassword123', tenantId }),
  });
  assert.equal(loginResponse.status, 403);
  assert.equal(
    (await loginResponse.json()).error,
    'This tenant has been deleted. A platform administrator can restore it.'
  );

  const restoreResponse = await fetch(`${baseUrl}/tenants/${tenantId}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'active' }),
  });
  assert.equal(restoreResponse.status, 200);
  assert.equal((await restoreResponse.json()).status, 'active');
  assert.equal((await authRepository.getTenantMeta(tenantId)).status, 'active');

  const restoredLoginResponse = await fetch(`${authBaseUrl}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: staffEmail, password: 'ValidPassword123', tenantId }),
  });
  assert.equal(restoredLoginResponse.status, 200);
});

test('does not allow tenant staff to delete tenants', async (t) => {
  if (!ready) return t.skip('DynamoDB Local is not running');
  const tenantId = `${Date.now()}2`;
  await addTenant(tenantId);

  const response = await deleteRequest(tenantId, tokenFor('TELLER', tenantId));
  assert.equal(response.status, 403);
  assert.equal((await authRepository.getTenantMeta(tenantId)).status, 'active');
});

test('does not allow deletion of the platform tenant', async (t) => {
  if (!ready) return t.skip('DynamoDB Local is not running');
  await assert.rejects(
    platformRepository.deleteTenant(0),
    (error) => error.status === 403
  );
});
