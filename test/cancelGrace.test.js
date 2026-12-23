const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_CANCEL_GRACE_MINUTES,
  normalizeCancelGraceMinutes,
  cancelChargeRequired,
} = require('../utils/cancelGrace');

const started = '2026-12-22T10:00:00.000Z';

function playing(overrides = {}) {
  return { status: 'checked_in', checked_in_at: started, ...overrides };
}

test('cancel grace defaults to 10 minutes and stays within a day', () => {
  assert.equal(DEFAULT_CANCEL_GRACE_MINUTES, 10);
  assert.equal(normalizeCancelGraceMinutes(undefined), 10);
  assert.equal(normalizeCancelGraceMinutes(''), 10);
  assert.equal(normalizeCancelGraceMinutes(-3), 0);
  assert.equal(normalizeCancelGraceMinutes(15.4), 15);
  assert.equal(normalizeCancelGraceMinutes(2000), 1440);
});

test('a playing session cancelled before 10 minutes is free', () => {
  const now = new Date('2026-12-22T10:09:59.000Z');
  assert.equal(cancelChargeRequired(playing(), 10, now), false);
});

test('a playing session cancelled at or after 10 minutes is charged', () => {
  assert.equal(cancelChargeRequired(playing(), 10, new Date('2026-12-22T10:10:00.000Z')), true);
  assert.equal(cancelChargeRequired(playing(), 10, new Date('2026-12-22T10:25:00.000Z')), true);
});

test('reserved bookings and a zero-minute grace follow the same rule', () => {
  assert.equal(cancelChargeRequired({ status: 'reserved', starts_at: started }, 10, new Date('2026-12-22T11:00:00.000Z')), false);
  assert.equal(cancelChargeRequired(playing(), 0, new Date('2026-12-22T10:00:00.000Z')), true);
});
