const { test, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const {
  HOLD_MS,
  CODE_PATTERN,
  holdUntil,
  randomCheckinCode,
  allCheckinCodes,
  isHeld,
} = require('../utils/checkinCode');
const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const bookingRepository = require('../repositories/dynamodb/bookingDynamoRepository');
const promotionService = require('../services/promotionService');
const bookingService = require('../services/bookingService');

const TENANT = 'shop-1';
const OPEN_ALL_DAY = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, { open: '00:00', close: '23:59' }])
);

test('a check-in code is one uppercase letter and two digits', () => {
  assert.match(randomCheckinCode(() => 0), CODE_PATTERN);
  assert.equal(randomCheckinCode(() => 0), 'A00');
  assert.equal(allCheckinCodes().length, 2600);
  assert.equal(allCheckinCodes()[0], 'A00');
  assert.equal(allCheckinCodes()[2599], 'Z99');
});

test('a code stays held for four hours', () => {
  const now = new Date('2026-12-22T10:00:00.000Z');
  const until = holdUntil(now);
  assert.equal(Date.parse(until) - now.getTime(), HOLD_MS);
  assert.equal(isHeld({ available_at: until }, now.toISOString()), true);
  assert.equal(isHeld({ available_at: until }, until), false);
});

beforeEach(() => {
  mock.restoreAll();
  mock.method(resourceRepository, 'getAll', async () => [
    { id: 'r1', name: 'Court 1', capacity: 4, booking_mode: 'exclusive', opening_hours: OPEN_ALL_DAY, is_active: true },
  ]);
  mock.method(promotionService, 'getActive', async () => []);
  mock.method(bookingRepository, 'list', async () => []);
  mock.method(packageRepository, 'getAll', async () => [
    {
      id: 'p1',
      name: '60 minutes',
      base_minutes: 60,
      base_price: 10,
      extension_minutes: 30,
      extension_price: 4,
      grace_minutes: 5,
      included_people: 4,
      price_per_extra_person: 0,
      resource_ids: ['r1'],
      is_active: true,
    },
  ]);
});

test('a walk-in check-in stores a tag that is held for four hours', async () => {
  const claimed = [];
  mock.method(bookingRepository, 'claimCheckinCode', async (_tenant, code, bookingId, _now, availableAt) => {
    claimed.push({ code, bookingId, availableAt });
    return true;
  });
  mock.method(bookingRepository, 'createWithSlots', async (_tenant, id, data) => ({ ...data, id }));

  const booking = await bookingService.createBooking(
    TENANT,
    {
      resource_id: 'r1',
      package_id: 'p1',
      people: 1,
      starts_at: '2026-12-22T12:00:00+02:00',
      walk_in: true,
    },
    new Date('2026-12-22T10:00:00.000Z')
  );

  assert.match(booking.checkin_code, CODE_PATTERN);
  assert.equal(booking.walk_in, true);
  assert.equal(booking.checkin_code_until, '2026-12-22T14:00:00.000Z');
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].code, booking.checkin_code);
});

test('a reserved booking gets its tag when it is checked in', async () => {
  mock.method(bookingRepository, 'getById', async () => ({
    id: 'b1',
    status: 'reserved',
    resource_id: 'r1',
    booking_mode: 'exclusive',
    slot_minutes: 30,
    base_minutes: 60,
    extension_minutes: 30,
    extensions: [],
    people: 1,
    capacity: 4,
    starts_at: '2026-12-22T12:00:00+02:00',
  }));
  mock.method(bookingRepository, 'claimCheckinCode', async () => true);
  mock.method(bookingRepository, 'replaceSlots', async (_tenant, booking, data) => ({ ...booking, ...data }));

  const checked = await bookingService.checkIn(
    TENANT,
    'b1',
    { starts_at: '2026-12-22T12:00:00+02:00' },
    new Date('2026-12-22T10:00:00.000Z')
  );
  assert.match(checked.checkin_code, CODE_PATTERN);
  assert.equal(checked.status, 'checked_in');
});

test('a booked guest can check in 30 minutes before the booking time', async () => {
  mock.method(bookingRepository, 'getById', async () => ({
    id: 'b1',
    status: 'reserved',
    resource_id: 'r1',
    booking_mode: 'exclusive',
    slot_minutes: 30,
    base_minutes: 60,
    extension_minutes: 30,
    extensions: [],
    people: 1,
    capacity: 4,
    starts_at: '2026-12-22T12:00:00+02:00',
  }));
  mock.method(bookingRepository, 'claimCheckinCode', async () => true);
  mock.method(bookingRepository, 'replaceSlots', async (_tenant, booking, data) => ({ ...booking, ...data }));

  await assert.rejects(
    bookingService.checkIn(TENANT, 'b1', { starts_at: '2026-12-22T11:29:00+02:00' }, new Date('2026-12-22T09:29:00.000Z')),
    (error) => error.status === 400 && /30 minutes before/.test(error.message)
  );
  const checked = await bookingService.checkIn(
    TENANT,
    'b1',
    { starts_at: '2026-12-22T11:30:00+02:00' },
    new Date('2026-12-22T09:30:00.000Z')
  );
  assert.equal(checked.status, 'checked_in');
});

test('a walk-in can start on an inactive resource outside posted hours', async () => {
  mock.method(resourceRepository, 'getAll', async () => [
    {
      id: 'r1',
      name: 'Play area 01',
      capacity: 20,
      booking_mode: 'shared',
      opening_hours: Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, { open: '16:00', close: '23:57' }])
      ),
      is_active: false,
    },
  ]);
  mock.method(bookingRepository, 'claimCheckinCode', async () => true);
  mock.method(bookingRepository, 'createWithSlots', async (_tenant, id, data) => ({ ...data, id }));

  const booking = await bookingService.createBooking(TENANT, {
    resource_id: 'r1',
    package_id: 'p1',
    people: 1,
    starts_at: '2026-12-22T14:05:00+02:00',
    walk_in: true,
  });
  assert.equal(booking.status, 'checked_in');
  assert.match(booking.checkin_code, CODE_PATTERN);
});

test('a taken tag is skipped so two live check-ins do not share a number', async () => {
  const attempts = [];
  mock.method(bookingRepository, 'claimCheckinCode', async (_tenant, code) => {
    attempts.push(code);
    return attempts.length > 1;
  });
  mock.method(bookingRepository, 'createWithSlots', async (_tenant, id, data) => ({ ...data, id }));

  const booking = await bookingService.createBooking(TENANT, {
    resource_id: 'r1',
    package_id: 'p1',
    people: 1,
    starts_at: '2026-12-22T12:00:00+02:00',
    walk_in: true,
  });
  assert.equal(attempts.length, 2);
  assert.equal(booking.checkin_code, attempts[1]);
});
