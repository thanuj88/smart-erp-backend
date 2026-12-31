const harness = require('./helpers/dynamoTestTable');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

let ready = false;
let admin;
let server;
let baseUrl;
let tokenService;
let tableName;
let client;

before(async () => {
  ready = await harness.isReachable();
  if (!ready) return;
  admin = await harness.createTable();
  tableName = harness.tableName;
  tokenService = require('../services/tokenService');
  client = require('../config/dynamodb').getDynamoClient();
  const permissionService = require('../services/permissionService');
  await permissionService.ensureSeeded();

  const app = express();
  app.use(express.json());
  app.use('/api/settings', require('../routes/settings'));
  server = await new Promise((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/settings`;
});

after(async () => {
  if (!ready) return;
  await new Promise((resolve) => server.close(resolve));
  await harness.dropTable(admin);
  require('../repositories/dynamodb/rbacDynamoRepository').client.destroy();
});

const tokenFor = (role, tenantId) =>
  tokenService.signAccessToken(
    { id: 'reset-test-user', username: 'reset-test-user', role, tenant_id: tenantId },
    null,
    []
  );

async function putRecord(tenantId, sk, entityType) {
  const { PutCommand } = require('@aws-sdk/lib-dynamodb');
  const { tenantPk } = require('../utils/tenant');
  await client.send(
    new PutCommand({
      TableName: tableName,
      Item: { PK: tenantPk(tenantId), SK: sk, entityType, tenantId: String(tenantId) },
    })
  );
}

async function getRecord(tenantId, sk) {
  const { GetCommand } = require('@aws-sdk/lib-dynamodb');
  const { tenantPk } = require('../utils/tenant');
  const result = await client.send(
    new GetCommand({
      TableName: tableName,
      Key: { PK: tenantPk(tenantId), SK: sk },
    })
  );
  return result.Item || null;
}

async function resetRequest(tenantId, role, payload = { confirmation: 'RESET' }) {
  return fetch(`${baseUrl}/reset-business-data`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenFor(role, tenantId)}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
}

const it = (name, fn) =>
  test(name, async (t) => {
    if (!ready) return t.skip('DynamoDB Local is not running');
    return fn(t);
  });

it('deletes only business records for the signed-in tenant and preserves its setup', async () => {
  const tenantId = `${Date.now()}1`;
  const otherTenantId = `${Date.now()}2`;
  await Promise.all([
    putRecord(tenantId, 'METADATA', 'TENANT'),
    putRecord(tenantId, 'SETTINGS', 'TENANT_SETTINGS'),
    putRecord(tenantId, 'SUBSCRIPTION', 'SUBSCRIPTION'),
    putRecord(tenantId, 'USER#admin', 'USER'),
    putRecord(tenantId, 'BRANCH#main', 'BRANCH'),
    putRecord(tenantId, 'REFRESH_TOKEN#admin', 'REFRESH_TOKEN'),
    putRecord(tenantId, 'AUDIT_LOG#admin', 'AUDIT_LOG'),
    putRecord(tenantId, 'ACTIVITY_LOG#2026-01-01', 'ACTIVITY_LOG'),
    putRecord(tenantId, 'PRODUCT#sample', 'PRODUCT'),
    putRecord(tenantId, 'ORDER#sample', 'ORDER'),
    putRecord(tenantId, 'NEW_BUSINESS_TYPE#sample', 'NEW_BUSINESS_TYPE'),
    putRecord(otherTenantId, 'PRODUCT#keep', 'PRODUCT'),
  ]);

  const response = await resetRequest(tenantId, 'TENANT_ADMIN', {
    confirmation: 'RESET',
    tenantId: otherTenantId,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).deletedCount, 3);

  for (const key of [
    'METADATA',
    'SETTINGS',
    'SUBSCRIPTION',
    'USER#admin',
    'BRANCH#main',
    'REFRESH_TOKEN#admin',
    'AUDIT_LOG#admin',
    'ACTIVITY_LOG#2026-01-01',
  ]) {
    assert.ok(await getRecord(tenantId, key), `${key} should be preserved`);
  }
  for (const key of ['PRODUCT#sample', 'ORDER#sample', 'NEW_BUSINESS_TYPE#sample']) {
    assert.equal(await getRecord(tenantId, key), null, `${key} should be deleted`);
  }
  assert.ok(await getRecord(otherTenantId, 'PRODUCT#keep'));
});

it('requires explicit reset confirmation and leaves data unchanged without it', async () => {
  const tenantId = `${Date.now()}3`;
  await putRecord(tenantId, 'PRODUCT#keep', 'PRODUCT');

  const response = await resetRequest(tenantId, 'TENANT_ADMIN', { confirmation: 'not-reset' });
  assert.equal(response.status, 400);
  assert.ok(await getRecord(tenantId, 'PRODUCT#keep'));
});

it("deletes business records in batches larger than DynamoDB's write limit", async () => {
  const tenantId = `${Date.now()}5`;
  await Promise.all(
    Array.from({ length: 27 }, (_, index) =>
      putRecord(tenantId, `PRODUCT#${index}`, 'PRODUCT')
    )
  );

  const response = await resetRequest(tenantId, 'TENANT_ADMIN');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).deletedCount, 27);
  assert.equal(await getRecord(tenantId, 'PRODUCT#0'), null);
  assert.equal(await getRecord(tenantId, 'PRODUCT#26'), null);
});

it('denies users without the tenant-admin role without deleting tenant data', async () => {
  const tenantId = `${Date.now()}4`;
  await putRecord(tenantId, 'PRODUCT#keep', 'PRODUCT');

  for (const role of ['TELLER', 'MANAGER', 'SUPER_ADMIN']) {
    const response = await resetRequest(tenantId, role);
    assert.equal(response.status, 403, `${role} should not be allowed to reset data`);
  }
  assert.ok(await getRecord(tenantId, 'PRODUCT#keep'));
});
