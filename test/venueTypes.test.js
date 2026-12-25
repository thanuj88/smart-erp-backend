const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  readVenueType,
  readBookingMode,
  venueProfile,
  normalizeStoredVenue,
  starterFor,
  defaultBookingMode,
  isEventVenue,
  usesBookingAdvance,
  VENUE_KEYS,
} = require('../config/venueTypes');
const { tenantModuleView } = require('../config/businessTypes');

test('a booking shop accepts each venue type and rejects unknown ones', () => {
  for (const key of VENUE_KEYS) {
    assert.equal(readVenueType(key, 'booking'), key);
  }
  assert.equal(readVenueType('Sports_Courts', 'booking'), 'sports_courts');
  assert.throws(() => readVenueType('gym', 'booking'), { status: 400 });
});

test('a retail shop cannot send a venue type', () => {
  assert.equal(readVenueType(undefined, 'retail'), null);
  assert.equal(readVenueType('', 'retail'), null);
  assert.throws(() => readVenueType('play_area', 'retail'), { status: 400 });
});

test('a booking shop with no venue type gets the generic profile', () => {
  assert.equal(readVenueType(undefined, 'booking'), null);
  const profile = venueProfile({ business_type: 'booking' });
  assert.equal(profile.type, null);
  assert.deepEqual(profile.terms, {});
  assert.equal(profile.resourceMode, 'exclusive');
  assert.deepEqual(profile.checklist, ['resources', 'hours', 'packages', 'firstBooking']);
});

test('a retail shop has no venue profile, even with a stray stored venue', () => {
  assert.equal(venueProfile({ business_type: 'retail', venue_type: 'play_area' }), null);
  assert.equal(tenantModuleView({ business_type: 'retail', venue_type: 'play_area' }).venueType, null);
});

test('the venue profile carries wording and the default booking mode', () => {
  const play = venueProfile({ business_type: 'booking', venue_type: 'play_area' });
  assert.equal(play.terms.resources, 'Zones');
  assert.equal(play.terms.customers, undefined);
  assert.equal(play.terms.customer, undefined);
  assert.equal(play.resourceMode, 'shared');
  assert.equal(venueProfile({ business_type: 'booking', venue_type: 'sports_courts' }).terms.resource, 'Court');
  assert.equal(defaultBookingMode('play_area'), 'shared');
  assert.equal(defaultBookingMode('gaming'), 'exclusive');
  assert.equal(defaultBookingMode(null), 'exclusive');
  assert.equal(isEventVenue('play_area'), true);
  assert.equal(isEventVenue('party_venue'), true);
  assert.equal(isEventVenue('sports_courts'), false);
  assert.equal(isEventVenue('gaming'), false);
  assert.equal(usesBookingAdvance('play_area'), false);
  assert.equal(usesBookingAdvance('sports_courts'), false);
  assert.equal(usesBookingAdvance('party_venue'), false);
  assert.equal(usesBookingAdvance('gaming'), false);
  assert.equal(usesBookingAdvance(null), false);
});

test('stored venue types are normalised and unknown values read as none', () => {
  assert.equal(normalizeStoredVenue('PARTY_VENUE'), 'party_venue');
  assert.equal(normalizeStoredVenue('gym'), null);
  assert.equal(tenantModuleView({ business_type: 'booking', venue_type: 'gaming' }).venue_type, 'gaming');
});

test('every starter package points at a starter resource', () => {
  for (const key of VENUE_KEYS) {
    const starter = starterFor(key);
    assert.ok(starter.resources.length > 0, key);
    starter.packages.forEach((pkg) => {
      assert.ok(pkg.resources.length > 0, `${key} ${pkg.name}`);
      pkg.resources.forEach((index) => assert.ok(starter.resources[index], `${key} ${pkg.name}`));
    });
  }
  assert.equal(starterFor(null), null);
});

test('booking mode accepts exclusive and shared only', () => {
  assert.equal(readBookingMode(undefined), 'exclusive');
  assert.equal(readBookingMode('', 'shared'), 'shared');
  assert.equal(readBookingMode('Shared'), 'shared');
  assert.throws(() => readBookingMode('open'), { status: 400 });
});
