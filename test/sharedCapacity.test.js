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
const START = '2026-12-14T10:00:00+05:30';

function book(resourceId, people) {
  return bookingService.createBooking(TENANT, {
    resourceId,
    packageId: 'p1',
    people,
    startsAt: START,
  });
}

function slot(sk) {
  return table.get(`TENANT#${TENANT}|${sk}`);
}

beforeEach(() => {
  mock.restoreAll();
  table = new Map();
  bookingRepository.client.send = fakeSend;
  mock.method(resourceRepository, 'getAll', async () => [hall, room]);
  mock.method(packageRepository, 'getAll', async () => [pkg, privateHire]);
  mock.method(promotionService, 'getActive', async () => []);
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

test('a group bigger than the places left is refused, a group that fits is not', async () => {
  await book('hall', 7);
  await assert.rejects(book('hall', 4), (error) => error.status === 409 && error.available === 3);
  await book('hall', 3);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1030').used, 10);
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
  });
  assert.equal(hired.people, 3);
  assert.equal(hired.slot_people, 10);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 10);
  await assert.rejects(book('hall', 1), (error) => error.status === 409);
  await bookingService.cancelBooking(TENANT, hired.id);
  assert.equal(slot('SLOTCAP#hall#2026-12-14#1000').used, 0);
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
