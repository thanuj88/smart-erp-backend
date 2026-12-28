const { test, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const { seedStarter, seedStarterSafely } = require('../services/venueStarterService');

let resources;
let packages;

beforeEach(() => {
  mock.restoreAll();
  resources = [];
  packages = [];
  mock.method(resourceRepository, 'getAll', async () => resources);
  mock.method(resourceRepository, 'create', async (tenantId, data) => {
    const row = { ...data, id: `r${resources.length + 1}`, tenant_id: tenantId };
    resources.push(row);
    return row;
  });
  mock.method(packageRepository, 'create', async (tenantId, data) => {
    const row = { ...data, id: `p${packages.length + 1}`, tenant_id: tenantId };
    packages.push(row);
    return row;
  });
});

test('a play area gets linked packages with an advance share', async () => {
  const result = await seedStarter('shop-1', 'play_area');
  assert.deepEqual(result, { resources: 2, packages: 2 });
  assert.equal(resources[0].booking_mode, 'shared');
  assert.equal(resources[1].booking_mode, 'exclusive');
  assert.deepEqual(packages[0].resource_ids, ['r1']);
  assert.deepEqual(packages[1].resource_ids, ['r2']);
  assert.ok(resources.every((row) => row.starter === true));
  assert.ok(packages.every((row) => row.starter === true && row.base_price === 0));
  assert.ok(packages.every((row) => row.advance_percent === 25));
});

test('a party venue starts its booking packages with an advance share', async () => {
  await seedStarter('shop-1', 'party_venue');
  assert.ok(packages.every((row) => row.advance_percent === 25));
});

test('sports court packages support an advance', async () => {
  await seedStarter('shop-1', 'sports_courts');
  assert.deepEqual(resources.map((row) => row.name), ['Court 1', 'Court 2']);
  assert.ok(resources.every((row) => row.booking_mode === 'exclusive'));
  assert.deepEqual(packages[0].resource_ids, ['r1', 'r2']);
  assert.equal(packages[0].advance_percent, 25);
});

test('a shop that already has resources is left alone', async () => {
  resources.push({ id: 'existing', name: 'Court A' });
  const result = await seedStarter('shop-1', 'gaming');
  assert.deepEqual(result, { resources: 0, packages: 0 });
  assert.equal(packages.length, 0);
});

test('retail shops and booking shops without a venue get no starter data', async () => {
  assert.equal(await seedStarterSafely('shop-1', 'retail', 'play_area'), null);
  assert.equal(await seedStarterSafely('shop-1', 'booking', null), null);
  assert.equal(resources.length, 0);
});

test('a seeding failure does not throw', async () => {
  mock.method(resourceRepository, 'getAll', async () => {
    throw new Error('table down');
  });
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await seedStarterSafely('shop-1', 'booking', 'party_venue'), null);
  } finally {
    console.error = original;
  }
});
