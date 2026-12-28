const { test, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const bookingRepository = require('../repositories/dynamodb/bookingDynamoRepository');
const promotionService = require('../services/promotionService');
const customerService = require('../services/customerService');
const bookingService = require('../services/bookingService');
const { getAuthRepository } = require('../repositories/factory');
const planAccessService = require('../services/planAccessService');

const TENANT = 'shop-1';
const NOW = new Date('2026-12-23T07:00:00.000Z');
const OPEN_ALL_DAY = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, { open: '09:00', close: '21:00' }])
);

beforeEach(() => {
  mock.restoreAll();
  mock.method(resourceRepository, 'getAll', async () => [
    {
      id: 'floor',
      name: 'Play floor',
      capacity: 20,
      booking_mode: 'shared',
      opening_hours: OPEN_ALL_DAY,
      is_active: true,
    },
  ]);
  mock.method(packageRepository, 'getAll', async () => [
    {
      id: 'play',
      name: '1 hour',
      base_minutes: 60,
      base_price: 1000,
      extension_minutes: 30,
      extension_price: 0,
      grace_minutes: 10,
      included_people: 1,
      price_per_extra_person: 0,
      resource_ids: ['floor'],
      is_active: true,
    },
  ]);
  mock.method(promotionService, 'getActive', async () => []);
  mock.method(customerService, 'lookupByPhone', async () => null);
  mock.method(bookingRepository, 'list', async () => []);
  mock.method(bookingRepository, 'createWithSlots', async (_tenant, id, data) => ({ ...data, id }));
  mock.method(bookingRepository, 'claimCheckinCode', async () => true);
  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: 'play_area',
  }));
  mock.method(planAccessService, 'assertTenantHasFeature', async () => {});
});

test('add customer on check-in saves the guest name and phone to the customer list', async () => {
  const created = [];
  mock.method(customerService, 'create', async (_tenant, data) => {
    created.push(data);
    return { id: 'cust-1', name: data.name, phone: data.phone };
  });

  const booking = await bookingService.createBooking(TENANT, {
    resource_id: 'floor',
    package_id: 'play',
    people: 1,
    customer_name: 'Maya',
    customer_phone: '0771234567',
    add_customer: true,
    starts_at: '2026-12-23T10:00:00+02:00',
    walk_in: true,
  }, NOW);

  assert.equal(created.length, 1);
  assert.equal(created[0].name, 'Maya');
  assert.equal(created[0].phone, '0771234567');
  assert.equal(booking.customer_id, 'cust-1');
  assert.equal(booking.customer_name, 'Maya');
  assert.equal(booking.customer_phone, '0771234567');
});

test('walk-in check-in automatically adds a new customer when name and phone are provided', async () => {
  const created = [];
  mock.method(customerService, 'create', async (_tenant, data) => {
    created.push(data);
    return { id: 'cust-auto', name: data.name, phone: data.phone };
  });

  const booking = await bookingService.createBooking(TENANT, {
    resource_id: 'floor',
    package_id: 'play',
    people: 1,
    customer_name: 'Maya',
    customer_phone: '0771234567',
    starts_at: '2026-12-23T10:00:00+02:00',
    walk_in: true,
  }, NOW);

  assert.equal(created.length, 1);
  assert.equal(booking.customer_id, 'cust-auto');
});

test('walk-in check-in links an existing phone without creating a duplicate', async () => {
  mock.method(customerService, 'lookupByPhone', async () => ({
    id: 'cust-existing',
    name: 'Saved Maya',
    phone: '0771234567',
  }));
  mock.method(customerService, 'create', async () => {
    throw new Error('should not create');
  });

  const booking = await bookingService.createBooking(TENANT, {
    resource_id: 'floor',
    package_id: 'play',
    people: 1,
    customer_name: 'Maya',
    customer_phone: '0771234567',
    starts_at: '2026-12-23T10:00:00+02:00',
    walk_in: true,
  }, NOW);

  assert.equal(booking.customer_id, 'cust-existing');
  assert.equal(booking.customer_name, 'Saved Maya');
});

test('walk-in check-in without both customer details stays unlisted', async () => {
  mock.method(customerService, 'create', async () => {
    throw new Error('should not create');
  });

  const booking = await bookingService.createBooking(TENANT, {
    resource_id: 'floor',
    package_id: 'play',
    people: 1,
    customer_name: 'Maya',
    starts_at: '2026-12-23T10:00:00+02:00',
    walk_in: true,
  }, NOW);

  assert.equal(booking.customer_id, null);
  assert.equal(booking.customer_name, 'Maya');
});

test('add customer on check-in needs the guest name and phone', async () => {
  mock.method(customerService, 'create', async () => {
    throw new Error('should not create');
  });

  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resource_id: 'floor',
      package_id: 'play',
      people: 1,
      customer_phone: '0771234567',
      add_customer: true,
      starts_at: '2026-12-23T10:00:00+02:00',
      walk_in: true,
    }, NOW),
    /Guest name is required/
  );
  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resource_id: 'floor',
      package_id: 'play',
      people: 1,
      customer_name: 'Maya',
      add_customer: true,
      starts_at: '2026-12-23T10:00:00+02:00',
      walk_in: true,
    }, NOW),
    /Phone is required/
  );
});

test('add customer on a new booking uses the parent name and phone', async () => {
  const created = [];
  mock.method(customerService, 'create', async (_tenant, data) => {
    created.push(data);
    return { id: 'cust-2', name: data.name, phone: data.phone };
  });

  const booking = await bookingService.createBooking(TENANT, {
    event_booking: true,
    resource_id: 'floor',
    package_id: 'play',
    people: 2,
    customer_name: 'Nimali',
    customer_phone: '0777654321',
    child_name: 'Ama',
    add_customer: true,
    starts_at: '2026-12-23T11:00:00+02:00',
    agreed_price: 1000,
    advance_paid: 250,
    advance_method: 'cash',
    status: 'confirmed',
  }, NOW);

  assert.equal(created.length, 1);
  assert.equal(created[0].name, 'Nimali');
  assert.equal(created[0].phone, '0777654321');
  assert.equal(booking.customer_id, 'cust-2');
});

test('add customer links an existing phone instead of creating a duplicate', async () => {
  mock.method(customerService, 'lookupByPhone', async () => ({
    id: 'cust-9',
    name: 'Saved Maya',
    phone: '0771234567',
  }));
  mock.method(customerService, 'create', async () => {
    throw new Error('should not create');
  });

  const booking = await bookingService.createBooking(TENANT, {
    resource_id: 'floor',
    package_id: 'play',
    people: 1,
    customer_name: 'Maya',
    customer_phone: '0771234567',
    add_customer: true,
    starts_at: '2026-12-23T10:00:00+02:00',
    walk_in: true,
  }, NOW);

  assert.equal(booking.customer_id, 'cust-9');
  assert.equal(booking.customer_name, 'Saved Maya');
});
