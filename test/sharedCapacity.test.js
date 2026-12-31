const { test, beforeEach, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const bookingRepository = require('../repositories/dynamodb/bookingDynamoRepository');
const promotionService = require('../services/promotionService');
const bookingService = require('../services/bookingService');

const TENANT = 'shop-1';
const originalSend = bookingRepository.client.send;
let table;

const keyOf = (key) => `${key.PK}|${key.SK}`;

function cancelled(index, count) {
  const error = new Error('Transaction cancelled');
  error.name = 'TransactionCanceledException';
  error.CancellationReasons = Array.from({ length: count }, (_, i) => ({
    Code: i === index ? 'ConditionalCheckFailed' : 'None',
  }));
  return error;
}

function applySet(item, expression, names = {}, values = {}) {
  const setPart = expression.split(/\bSET\b/)[1];
  if (!setPart) return;
  setPart.split(',').forEach((pair) => {
    const [left, right] = pair.split('=').map((part) => part.trim());
    item[names[left] || left] = values[right];
  });
}

function stage(next, action) {
  if (action.Put) {
    const id = keyOf(action.Put.Item);
    if (action.Put.ConditionExpression && next.has(id)) return false;
    next.set(id, { ...action.Put.Item });
    return true;
  }
  if (action.Delete) {
    next.delete(keyOf(action.Delete.Key));
    return true;
  }
  const { Key, UpdateExpression, ExpressionAttributeNames, ExpressionAttributeValues: values } = action.Update;
  const id = keyOf(Key);
  const current = next.get(id);
  if (UpdateExpression.startsWith('ADD #used')) {
    const used = current?.used;
    if (values[':max'] !== undefined && used !== undefined && !(used <= values[':max'])) return false;
    const item = { ...Key, ...current };
    item.used = (used || 0) + values[':delta'];
    applySet(item, UpdateExpression.replace(/^ADD #used :delta /, ''), ExpressionAttributeNames, values);
    next.set(id, item);
    return true;
  }
  if (!current) return false;
  const item = { ...current };
  applySet(item, UpdateExpression, ExpressionAttributeNames, values);
  next.set(id, item);
  return true;
}

async function fakeSend(command) {
  const type = command.constructor.name;
  if (type === 'GetCommand') {
    const item = table.get(keyOf(command.input.Key));
    return { Item: item ? { ...item } : undefined };
  }
  if (type === 'QueryCommand') {
    const pk = command.input.ExpressionAttributeValues[':pk'];
    const prefix = command.input.ExpressionAttributeValues[':sk'];
    const Items = [...table.values()].filter((item) => item.PK === pk && String(item.SK).startsWith(prefix));
    return { Items };
  }
  if (type === 'TransactWriteCommand') {
    const actions = command.input.TransactItems;
    const next = new Map(table);
    for (let index = 0; index < actions.length; index += 1) {
      if (!stage(next, actions[index])) throw cancelled(index, actions.length);
    }
    table = next;
    return {};
  }
  throw new Error(`Unexpected command ${type}`);
}

const hall = {
  id: 'hall',
  name: 'Soft play hall',
  capacity: 10,
  booking_mode: 'shared',
  opening_hours: { mon: { open: '09:00', close: '21:00' } },
};
const room = { ...hall, id: 'room', name: 'Party room', booking_mode: 'exclusive' };
const pkg = { id: 'p1', name: '1 hour play', base_minutes: 60, extension_minutes: 30, included_people: 1 };
const privateHire = { ...pkg, id: 'private', name: 'Private hire', book_whole: true };
const threeHourMinuteExtension = {
  ...pkg,
  id: 'three-hour-minute-extension',
  name: 'Three hour package with one-minute extension',
  base_minutes: 180,
  extension_minutes: 1,
};
const START = '2026-12-14T10:00:00+05:30';
const NOW = new Date('2026-12-14T03:00:00.000Z');

function book(resourceId, people) {
  return bookingService.createBooking(TENANT, {
    resourceId,
    packageId: 'p1',
    people,
    startsAt: START,
  }, NOW);
}

function slot(sk) {
  return table.get(`TENANT#${TENANT}|${sk}`);
}

beforeEach(() => {
  mock.restoreAll();
  table = new Map();
  bookingRepository.client.send = fakeSend;
  mock.method(resourceRepository, 'getAll', async () => [hall, room]);
  mock.method(packageRepository, 'getAll', async () => [pkg, privateHire, threeHourMinuteExtension]);
  mock.method(promotionService, 'getActive', async () => []);
  mock.method(bookingRepository, 'claimCheckinCode', async () => true);
});

after(() => {
  bookingRepository.client.send = originalSend;
  bookingRepository.client.destroy?.();
});

test('a shared resource takes groups until it is full, then refuses with the places left', async () => {
  const first = await book('hall', 6);
  assert.equal(first.booking_mode, 'shared');
  assert.ok(first.slot_sks.every((sk) => sk.startsWith('SLOTCAP#hall#')));
  await book('hall', 4);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 10);

  await assert.rejects(book('hall', 1), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.available, 0);
    assert.match(error.message, /That time is full/);
    return true;
  });
});

test('a 180-minute booking stays within the transaction limit when another package extends by one minute', async () => {
  const booking = await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: threeHourMinuteExtension.id,
    people: 10,
    startsAt: START,
  }, NOW);

  assert.equal(booking.slot_minutes, 5);
  assert.equal(booking.slot_sks.length, 36);
  await assert.rejects(book('hall', 1), (error) => error.status === 409);
});

test('a group bigger than the places left is refused, a group that fits is not', async () => {
  await book('hall', 7);
  await assert.rejects(book('hall', 4), (error) => error.status === 409 && error.available === 3);
  await book('hall', 3);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1030').used, 10);
});

test('editing a shared booking updates the number of held places', async () => {
  const booking = await book('hall', 6);
  const updated = await bookingService.updateBooking(TENANT, booking.id, {
    resource_id: 'hall',
    package_id: 'p1',
    people: 8,
    starts_at: START,
    status: 'pending',
  }, NOW);

  assert.equal(updated.people, 8);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 8);
  await assert.rejects(book('hall', 3), (error) => error.status === 409 && error.available === 2);
});

test('cancelling and marking a no-show give the places back', async () => {
  const big = await book('hall', 8);
  const small = await book('hall', 2);
  await bookingService.cancelBooking(TENANT, big.id);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 2);
  await bookingService.markNoShow(TENANT, small.id);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 0);
  await book('hall', 10);
});

test('a package that books the whole resource fills a shared hall and blocks other groups', async () => {
  const hired = await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'private',
    people: 3,
    startsAt: START,
  }, NOW);
  assert.equal(hired.people, 3);
  assert.equal(hired.slot_people, 10);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 10);
  await assert.rejects(book('hall', 1), (error) => error.status === 409);
  await bookingService.cancelBooking(TENANT, hired.id);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 0);
});

test('a walk-in is allowed when the booked guests arrive after the session ends', async () => {
  await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 10,
    startsAt: '2026-12-14T16:00:00+05:30',
  }, NOW);
  const walk = await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 1,
    startsAt: '2026-12-14T13:47:00+05:30',
    walk_in: true,
  }, new Date('2026-12-14T08:17:00.000Z'));
  assert.equal(walk.status, 'checked_in');
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1600').used, 10);
});

test('a walk-in is refused once it would still be running when a 15:01 booking starts', async () => {
  await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 10,
    startsAt: '2026-12-14T15:01:00+05:30',
  }, NOW);
  const early = await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 1,
    startsAt: '2026-12-14T13:47:00+05:30',
    walk_in: true,
  }, new Date('2026-12-14T08:17:00.000Z'));
  assert.equal(early.status, 'checked_in');
  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resourceId: 'hall',
      packageId: 'p1',
      people: 1,
      startsAt: '2026-12-14T14:02:00+05:30',
      walk_in: true,
    }, new Date('2026-12-14T08:32:00.000Z')),
    (error) => error.status === 409 && /full/.test(error.message)
  );
});

test('checkout gives the places back so a walk-in can start', async () => {
  const held = await book('hall', 10);
  await bookingRepository.replaceSlots(TENANT, held, { status: 'completed' }, held.slot_sks);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 10);
  await bookingService.releaseClosedSlots(TENANT);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 0);
  const walk = await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 1,
    startsAt: START,
    walk_in: true,
  }, new Date('2026-12-14T04:30:00.000Z'));
  assert.equal(walk.status, 'checked_in');
});

test('a walk-in cannot take places already held by a booking that has not checked in', async () => {
  await book('hall', 10);
  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resourceId: 'hall',
      packageId: 'p1',
      people: 1,
      startsAt: START,
      walk_in: true,
    }, new Date('2026-12-14T04:30:00.000Z')),
    (error) => error.status === 409 && error.available === 0
  );
});

test('a walk-in is refused when booked guests are due and have not checked in', async () => {
  await book('hall', 10);
  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resourceId: 'hall',
      packageId: 'p1',
      people: 1,
      startsAt: '2026-12-14T11:05:00+05:30',
      walk_in: true,
    }, new Date('2026-12-14T05:35:00.000Z')),
    (error) => error.status === 409 && /full/.test(error.message)
  );
});

test('a missed booking from a previous day does not block a walk-in today', async () => {
  await book('hall', 10);

  const walk = await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 1,
    startsAt: '2026-12-15T10:00:00+05:30',
    walk_in: true,
  }, new Date('2026-12-15T04:30:00.000Z'));

  assert.equal(walk.status, 'checked_in');
  assert.equal(walk.service_date, '2026-12-15');
});

test('a full 16:00 booking blocks 16:30 and allows 17:00', async () => {
  await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 10,
    startsAt: '2026-12-14T16:00:00+05:30',
  }, NOW);
  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resourceId: 'hall',
      packageId: 'p1',
      people: 1,
      startsAt: '2026-12-14T16:30:00+05:30',
    }, NOW),
    (error) => error.status === 409 && error.available === 0
  );
  const later = await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 1,
    startsAt: '2026-12-14T17:00:00+05:30',
  }, NOW);
  assert.equal(later.starts_at, '2026-12-14T17:00:00+05:30');
});

test('an exclusive resource still locks the whole slot', async () => {
  const first = await book('room', 2);
  assert.equal(first.booking_mode, 'exclusive');
  assert.ok(first.slot_sks.every((sk) => sk.startsWith('SLOT#room#')));
  await assert.rejects(book('room', 1), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /already booked/);
    return true;
  });
});

test('a pre-booking cannot start on a day or time that has already passed', async () => {
  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resourceId: 'hall',
      packageId: 'p1',
      people: 1,
      startsAt: START,
    }, new Date('2026-12-14T05:00:00.000Z')),
    (error) => error.status === 400 && /have not passed/.test(error.message)
  );
});

test('people still checked in hold places for a later booking the same day', async () => {
  await bookingService.createBooking(TENANT, {
    resourceId: 'hall',
    packageId: 'p1',
    people: 10,
    startsAt: '2026-12-14T10:00:00+05:30',
    walk_in: true,
  }, new Date('2026-12-14T04:30:00.000Z'));
  await assert.rejects(
    bookingService.createBooking(TENANT, {
      resourceId: 'hall',
      packageId: 'p1',
      people: 1,
      startsAt: '2026-12-14T16:00:00+05:30',
    }, new Date('2026-12-14T05:10:00.000Z')),
    (error) => error.status === 409 && error.available === 0
  );
});
