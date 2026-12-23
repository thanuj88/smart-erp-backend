const { test } = require('node:test');
const assert = require('node:assert/strict');
const { slotKeys, addMinutes } = require('../utils/bookingSlots');

test('slot locks use a shared grid so a longer booking blocks the shorter slots inside it', () => {
  const hour = slotKeys('court', '2026-12-13T14:00:00+02:00', '2026-12-13T15:00:00+02:00', 30).map(
    (slot) => slot.sk
  );
  const half = slotKeys('court', '2026-12-13T14:30:00+02:00', '2026-12-13T15:00:00+02:00', 30).map(
    (slot) => slot.sk
  );
  assert.deepEqual(hour, ['SLOT#court#2026-12-13#1400', 'SLOT#court#2026-12-13#1430']);
  assert.equal(half[0], hour[1]);
});

test('a booking that ends on a boundary does not hold the next slot', () => {
  const keys = slotKeys('court', '2026-12-13T14:00:00Z', '2026-12-13T15:00:00Z', 30);
  assert.equal(keys.some((slot) => slot.hhmm === '1500'), false);
});

test('adding minutes keeps the original offset', () => {
  assert.equal(addMinutes('2026-12-13T14:00:00+02:00', 90), '2026-12-13T15:30:00+02:00');
});
