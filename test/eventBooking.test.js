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

const party = {
  id: 'party',
  name: 'Basic',
  base_minutes: 120,
  base_price: 10000,
  extension_minutes: 30,
  extension_price: 0,
  grace_minutes: 10,
  included_people: 10,
  price_per_extra_person: 0,
  resource_ids: ['room'],
  book_whole: true,
  advance_percent: 25,
  is_active: true,
};

function eventInput(overrides = {}) {
  return {
    event_booking: true,
    package_id: 'party',
    customer_name: 'Nimali',
    customer_phone: '0771234567',
    child_name: 'Ama birthday',
    starts_at: '2026-12-23T10:00:00+02:00',
    child_count: 10,
    adult_count: 10,
    agreed_price: 10000,
    advance_paid: 2500,
    advance_method: 'cash',
    status: 'pending',
    exclusive: true,
    notes: 'Cake',
    ...overrides,
  };
}

beforeEach(() => {
  mock.restoreAll();
  mock.method(resourceRepository, 'getAll', async () => [
    {
      id: 'room',
      name: 'Party room',
      capacity: 20,
      booking_mode: 'exclusive',
      opening_hours: OPEN_ALL_DAY,
      is_active: true,
    },
  ]);
  mock.method(packageRepository, 'getAll', async () => [party]);
  mock.method(promotionService, 'getActive', async () => []);
  mock.method(customerService, 'lookupByPhone', async () => null);
  mock.method(bookingRepository, 'list', async () => []);
  mock.method(bookingRepository, 'createWithSlots', async (_tenant, id, data) => ({ ...data, id }));
  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: 'party_venue',
  }));
  mock.method(planAccessService, 'assertTenantHasFeature', async () => {});
});

test('an event booking stores the parent, child and pending status without a down payment', async () => {
  const booking = await bookingService.createBooking(TENANT, eventInput(), NOW);
  assert.equal(booking.customer_name, 'Nimali');
  assert.equal(booking.customer_phone, '0771234567');
  assert.equal(booking.child_name, 'Ama birthday');
  assert.equal(booking.people, 20);
  assert.equal(booking.agreed_price, 10000);
  assert.equal(booking.advance_paid, 0);
  assert.equal(booking.advance_method, '');
  assert.equal(booking.status, 'pending');
  assert.equal(booking.exclusive, true);
  assert.equal(booking.notes, 'Cake');
  assert.equal(booking.planned_ends_at, '2026-12-23T12:00:00+02:00');
});

test('a confirmed event does not need a down payment', async () => {
  const booking = await bookingService.createBooking(TENANT, eventInput({ status: 'confirmed', advance_paid: 0 }), NOW);
  assert.equal(booking.status, 'reserved');
  assert.equal(booking.advance_paid, 0);
});

test('an event booking needs the parent, phone and child or event name', async () => {
  await assert.rejects(bookingService.createBooking(TENANT, eventInput({ customer_name: '' }), NOW), /Parent \/ customer/);
  await assert.rejects(bookingService.createBooking(TENANT, eventInput({ customer_phone: '' }), NOW), /Phone is required/);
  await assert.rejects(bookingService.createBooking(TENANT, eventInput({ child_name: '' }), NOW), /Birthday child/);
});

test('events on the same resource keep a one hour gap', async () => {
  mock.method(bookingRepository, 'list', async () => [
    {
      id: 'held',
      status: 'pending',
      resource_id: 'room',
      exclusive: true,
      book_whole: true,
      child_name: 'Sahan',
      starts_at: '2026-12-23T10:00:00+02:00',
      planned_ends_at: '2026-12-23T12:00:00+02:00',
    },
  ]);
  await assert.rejects(
    bookingService.createBooking(TENANT, eventInput({ starts_at: '2026-12-23T12:30:00+02:00' }), NOW),
    /Leave 1 hour between events/
  );
  const later = await bookingService.createBooking(TENANT, eventInput({ starts_at: '2026-12-23T13:00:00+02:00' }), NOW);
  assert.equal(later.starts_at, '2026-12-23T13:00:00+02:00');
});

test('a sports booking does not ask for a birthday child and can follow straight after another booking', async () => {
  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: 'sports_courts',
  }));
  mock.method(bookingRepository, 'list', async () => [
    {
      id: 'held',
      status: 'reserved',
      resource_id: 'room',
      exclusive: true,
      book_whole: true,
      customer_name: 'Nimal',
      starts_at: '2026-12-23T10:00:00+02:00',
      planned_ends_at: '2026-12-23T12:00:00+02:00',
    },
  ]);

  const booking = await bookingService.createBooking(TENANT, eventInput({
    child_name: '',
    child_count: undefined,
    adult_count: undefined,
    people: 4,
    starts_at: '2026-12-23T12:00:00+02:00',
  }), NOW);
  assert.equal(booking.customer_name, 'Nimali');
  assert.equal(booking.child_name, null);
  assert.equal(booking.people, 4);
  assert.equal(booking.starts_at, '2026-12-23T12:00:00+02:00');
});

test('a play area or sports booking can be confirmed without an advance', async () => {
  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: 'play_area',
  }));
  const play = await bookingService.createBooking(TENANT, eventInput({
    status: 'confirmed',
    advance_paid: 0,
    advance_method: '',
  }), NOW);
  assert.equal(play.status, 'reserved');
  assert.equal(play.advance_paid, 0);
  assert.equal(play.advance_percent, 0);

  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: 'sports_courts',
  }));
  const sports = await bookingService.createBooking(TENANT, eventInput({
    child_name: '',
    child_count: undefined,
    adult_count: undefined,
    people: 4,
    status: 'confirmed',
    advance_paid: 2500,
    starts_at: '2026-12-23T14:00:00+02:00',
  }), NOW);
  assert.equal(sports.status, 'reserved');
  assert.equal(sports.advance_paid, 0);
});
