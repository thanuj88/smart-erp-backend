const { test } = require('node:test');
const assert = require('node:assert/strict');
const { priceSession } = require('../utils/sessionPricing');

const playArea = {
  basePrice: 10,
  extensionPrice: 4,
  extensionMinutes: 30,
  graceMinutes: 5,
  includedPeople: 1,
  pricePerExtraPerson: 0,
  plannedEndsAt: '2026-12-13T15:00:00Z',
};

test('checkout before the hour still charges the base price', () => {
  const priced = priceSession({ ...playArea, checkedOutAt: '2026-12-13T14:50:00Z' });
  assert.equal(priced.overtimeBlocks, 0);
  assert.equal(priced.charge, 10);
});

test('checkout exactly at the grace limit adds no block', () => {
  const priced = priceSession({ ...playArea, checkedOutAt: '2026-12-13T15:05:00Z' });
  assert.equal(priced.overtimeMinutes, 0);
  assert.equal(priced.overtimeBlocks, 0);
  assert.equal(priced.charge, 10);
});

test('one minute past the grace limit adds one block', () => {
  const priced = priceSession({ ...playArea, checkedOutAt: '2026-12-13T15:06:00Z' });
  assert.equal(priced.overtimeBlocks, 1);
  assert.equal(priced.charge, 14);
});

test('a play area hour plus twenty minutes is one overtime block', () => {
  const priced = priceSession({ ...playArea, checkedOutAt: '2026-12-13T15:20:00Z' });
  assert.equal(priced.overtimeMinutes, 15);
  assert.equal(priced.overtimeBlocks, 1);
  assert.equal(priced.charge, 14);
});

test('a manual extension plus overtime are both charged', () => {
  const priced = priceSession({
    ...playArea,
    plannedEndsAt: '2026-12-13T15:30:00Z',
    checkedOutAt: '2026-12-13T15:50:00Z',
    manualExtensions: 1,
  });
  assert.equal(priced.manualExtensions, 1);
  assert.equal(priced.overtimeBlocks, 1);
  assert.equal(priced.charge, 18);
});

test('extra people are added to the base price', () => {
  const priced = priceSession({
    ...playArea,
    people: 4,
    includedPeople: 2,
    pricePerExtraPerson: 3,
    checkedOutAt: '2026-12-13T14:30:00Z',
  });
  assert.equal(priced.extraPeople, 2);
  assert.equal(priced.charge, 16);
});

test('a second person is charged the package price when no extra-person rate is set', () => {
  const priced = priceSession({
    ...playArea,
    people: 2,
    includedPeople: 1,
    pricePerExtraPerson: 0,
    checkedOutAt: '2026-12-13T14:30:00Z',
  });
  assert.equal(priced.extraPeople, 1);
  assert.equal(priced.extraPeopleAmount, 10);
  assert.equal(priced.charge, 20);
});

test('people within the included count still pay only the package price', () => {
  const priced = priceSession({
    ...playArea,
    basePrice: 200,
    people: 2,
    includedPeople: 10,
    pricePerExtraPerson: 0,
    checkedOutAt: '2026-12-13T14:30:00Z',
  });
  assert.equal(priced.extraPeople, 0);
  assert.equal(priced.charge, 200);
});
