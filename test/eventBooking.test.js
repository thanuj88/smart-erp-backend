const { test, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const bookingRepository = require('../repositories/dynamodb/bookingDynamoRepository');
const promotionService = require('../services/promotionService');
const customerService = require('../services/customerService');
const bookingService = require('../services/bookingService');
const { getAuthRepository, getOrderRepository } = require('../repositories/factory');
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

test('a birthday booking stores its advance and remaining paid amount', async () => {
  const booking = await bookingService.createBooking(TENANT, eventInput(), NOW);
  assert.equal(booking.customer_name, 'Nimali');
  assert.equal(booking.customer_phone, '0771234567');
  assert.equal(booking.child_name, 'Ama birthday');
  assert.equal(booking.people, 20);
  assert.equal(booking.agreed_price, 10000);
  assert.equal(booking.advance_paid, 2500);
  assert.equal(booking.paid_amount, 2500);
  assert.equal(booking.advance_method, 'cash');
  assert.equal(booking.status, 'pending');
  assert.equal(booking.exclusive, true);
  assert.equal(booking.notes, 'Cake');
  assert.equal(booking.planned_ends_at, '2026-12-23T12:00:00+02:00');
});

test('a confirmed birthday booking needs the configured advance', async () => {
  const booking = await bookingService.createBooking(TENANT, eventInput({ status: 'confirmed' }), NOW);
  assert.equal(booking.status, 'reserved');
  assert.equal(booking.advance_paid, 2500);
  await assert.rejects(
    bookingService.createBooking(TENANT, eventInput({ status: 'confirmed', advance_paid: 0 }), NOW),
    /advance must be at least 25%/
  );
});

test('creating a booking advance records a sale with a booking receipt', async () => {
  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: null,
  }));
  mock.method(getOrderRepository(), 'processCashSale', async (_tenantId, _user, payload) => ({
    order_number: 'S-ADVANCE-1',
    total: 2500,
    sales: [{ item_name: payload.lines[0].name, total: 2500 }],
  }));
  const booking = await bookingService.createBooking(TENANT, eventInput(), NOW, {
    id: 'staff-1',
    username: 'staff',
  });
  assert.equal(booking.payment_receipt.order_number, 'S-ADVANCE-1');
  assert.equal(booking.payment_receipt.sales[0].item_name, 'Basic advance');
});

test('booking details include each unique receipt number from linked sales', async () => {
  const booking = await bookingService.createBooking(TENANT, eventInput({ advance_paid: 0 }), NOW);
  mock.method(bookingRepository, 'getById', async () => ({
    ...booking,
    order_number: 'S-CHECKOUT-1',
    checked_out_at: '2026-12-23T13:00:00.000Z',
  }));
  mock.method(getOrderRepository(), 'queryByTenant', async (_tenantId, options) => [
    { booking_id: booking.id, order_number: 'S-ADVANCE-1', sale_date: '2026-12-20T08:00:00.000Z' },
    { booking_id: booking.id, order_number: 'S-ADVANCE-1', sale_date: '2026-12-20T08:00:00.000Z' },
    { booking_id: booking.id, order_number: 'S-BALANCE-1', sale_date: '2026-12-21T08:00:00.000Z' },
    { booking_id: 'another-booking', order_number: 'S-OTHER-1', sale_date: '2026-12-19T08:00:00.000Z' },
  ].filter(options.filter));

  const detail = await bookingService.getBooking(TENANT, booking.id, NOW);
  assert.deepEqual(detail.receipt_numbers, ['S-ADVANCE-1', 'S-BALANCE-1', 'S-CHECKOUT-1']);
});

test('paying a booking balance records the collected amount and updates its paid total', async () => {
  let current = await bookingService.createBooking(TENANT, eventInput(), NOW);
  let paymentPayload;
  mock.method(bookingRepository, 'getById', async () => current);
  mock.method(bookingRepository, 'replaceSlots', async (_tenantId, booking, data) => {
    current = { ...booking, ...data };
    return current;
  });
  mock.method(getOrderRepository(), 'processCashSale', async (_tenantId, _user, payload) => {
    paymentPayload = payload;
    return { order_number: 'S-BALANCE-1', total: 7500, sales: [] };
  });

  const result = await bookingService.payBookingBalance(
    TENANT,
    { id: 'staff-1', username: 'staff' },
    current.id,
    { payment_method: 'card' },
    NOW
  );

  assert.equal(paymentPayload.lines[0].unitPrice, 7500);
  assert.equal(paymentPayload.lines[0].paymentMethod, 'card');
  assert.equal(paymentPayload.taxMode, 'inclusive');
  assert.equal(result.amount_paid, 7500);
  assert.equal(result.booking.paid_amount, 10000);
  assert.equal(result.payment_receipt.order_number, 'S-BALANCE-1');
  await assert.rejects(
    bookingService.payBookingBalance(TENANT, { id: 'staff-1', username: 'staff' }, current.id, {}, NOW),
    /no remaining balance/
  );
});

test('adding an advance to an edited booking records only the new payment', async () => {
  let current = await bookingService.createBooking(TENANT, eventInput(), NOW);
  let saleCalls = 0;
  let paymentPayload;
  mock.method(bookingRepository, 'getById', async () => current);
  mock.method(bookingRepository, 'replaceSlots', async (_tenantId, booking, data) => {
    current = { ...booking, ...data };
    return current;
  });
  mock.method(getOrderRepository(), 'processCashSale', async (_tenantId, _user, payload) => {
    saleCalls += 1;
    paymentPayload = payload;
    return { order_number: 'S-ADVANCE-EDIT-1', total: 1000, sales: [] };
  });

  await assert.rejects(
    bookingService.payBookingAdvance(TENANT, { id: 'staff-1' }, current.id, {
      amount: 8000,
      expected_paid_amount: 2500,
      idempotency_key: 'edit-advance-1',
    }, NOW),
    /more than the remaining balance/
  );

  const result = await bookingService.payBookingAdvance(
    TENANT,
    { id: 'staff-1', username: 'staff' },
    current.id,
    {
      amount: 1000,
      payment_method: 'card',
      expected_paid_amount: 2500,
      idempotency_key: 'edit-advance-1',
    },
    NOW
  );

  assert.equal(paymentPayload.lines[0].unitPrice, 1000);
  assert.equal(paymentPayload.lines[0].paymentMethod, 'card');
  assert.equal(result.booking.advance_paid, 3500);
  assert.equal(result.booking.paid_amount, 3500);
  assert.equal(result.payment_receipt.order_number, 'S-ADVANCE-EDIT-1');
  await assert.rejects(
    bookingService.payBookingAdvance(TENANT, { id: 'staff-1', username: 'staff' }, current.id, {
      amount: 1000,
      expected_paid_amount: 2500,
      idempotency_key: 'edit-advance-1',
    }, NOW),
    /payment changed/
  );
  assert.equal(saleCalls, 1);
});

test('editing a reservation reschedules it without changing money already collected', async () => {
  let current = await bookingService.createBooking(TENANT, eventInput(), NOW);
  mock.method(bookingRepository, 'getById', async () => current);
  mock.method(bookingRepository, 'replaceSlots', async (_tenantId, booking, data) => {
    current = { ...booking, ...data };
    return current;
  });

  const updated = await bookingService.updateBooking(TENANT, current.id, eventInput({
    starts_at: '2026-12-23T11:00:00+02:00',
    agreed_price: 12000,
  }), NOW);

  assert.equal(updated.starts_at, '2026-12-23T11:00:00+02:00');
  assert.equal(updated.agreed_price, 12000);
  assert.equal(updated.advance_paid, 2500);
  assert.equal(updated.paid_amount, 2500);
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

test('booking venues collect advances with and without an event profile', async () => {
  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: 'play_area',
  }));
  await assert.rejects(
    bookingService.createBooking(TENANT, eventInput({
      status: 'confirmed',
      advance_paid: 0,
      advance_method: '',
    }), NOW),
    /advance must be at least 25%/
  );
  const play = await bookingService.createBooking(TENANT, eventInput({ status: 'confirmed' }), NOW);
  assert.equal(play.status, 'reserved');
  assert.equal(play.advance_paid, 2500);
  assert.equal(play.advance_percent, 25);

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
  assert.equal(sports.advance_paid, 2500);
  assert.equal(sports.advance_percent, 25);

  mock.method(getAuthRepository(), 'getTenantMeta', async () => ({
    business_type: 'booking',
    venue_type: null,
  }));
  await assert.rejects(
    bookingService.createBooking(TENANT, eventInput({
      child_name: '',
      status: 'confirmed',
      advance_paid: 0,
      advance_method: '',
    }), NOW),
    /advance must be at least 25%/
  );
});
