const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  readBusinessType,
  resolveModules,
  sanitizeAddons,
  normalizeStoredType,
} = require('../config/businessTypes');

test('a tenant with no type resolves to retail modules', () => {
  assert.equal(normalizeStoredType(undefined), 'retail');
  assert.equal(normalizeStoredType(''), 'retail');
  assert.deepEqual(resolveModules({}), ['inventory', 'retailPos', 'installments', 'promotions']);
  assert.deepEqual(resolveModules({ business_type: null }), resolveModules({}));
});

test('creating a tenant accepts retail and booking and rejects anything else', () => {
  assert.equal(readBusinessType(undefined), 'retail');
  assert.equal(readBusinessType('retail'), 'retail');
  assert.equal(readBusinessType('Booking'), 'booking');
  assert.throws(() => readBusinessType('play-area'), { status: 400 });
});

test('a booking shop starts without stock and can add it on', () => {
  assert.deepEqual(resolveModules({ business_type: 'booking' }), ['promotions', 'bookings', 'sessions']);
  assert.deepEqual(resolveModules({ business_type: 'booking', enabled_modules: ['inventory'] }), [
    'promotions',
    'bookings',
    'sessions',
    'inventory',
    'retailPos',
  ]);
});

test('only the inventory add-on is stored', () => {
  assert.deepEqual(sanitizeAddons(['inventory', 'bookings', 'inventory']), ['inventory']);
  assert.deepEqual(sanitizeAddons('inventory'), []);
});
