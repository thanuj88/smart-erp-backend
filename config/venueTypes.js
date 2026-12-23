/**
 * A venue type tunes a booking shop: wording, starter resources and packages, the default
 * booking mode for new resources, and the setup checklist. It never switches modules on or
 * off; that stays with the business type. A booking shop with no venue type gets the
 * generic profile, which is how booking shops behaved before venue types existed.
 */

const BOOKING_MODES = ['exclusive', 'shared'];

const CHECKLIST = ['resources', 'hours', 'packages', 'firstBooking'];

const VENUE_TYPES = {
  play_area: {
    label: 'Indoor play area',
    description: 'Soft play, trampoline parks and kids zones',
    terms: { resource: 'Zone', resources: 'Zones', customer: 'Guardian', customers: 'Guardians', people: 'Children' },
    resourceMode: 'shared',
    starter: {
      resources: [
        { name: 'Soft play hall', capacity: 40 },
        { name: 'Party room', capacity: 20, booking_mode: 'exclusive' },
      ],
      packages: [
        { name: '1 hour play', base_minutes: 60, extension_minutes: 30, grace_minutes: 5, resources: [0] },
        { name: '2 hour party', base_minutes: 120, extension_minutes: 30, grace_minutes: 10, included_people: 10, resources: [1] },
      ],
    },
  },
  sports_courts: {
    label: 'Sports courts',
    description: 'Padel, futsal, badminton and tennis',
    terms: { resource: 'Court', resources: 'Courts', people: 'Players' },
    resourceMode: 'exclusive',
    starter: {
      resources: [
        { name: 'Court 1', capacity: 4 },
        { name: 'Court 2', capacity: 4 },
      ],
      packages: [
        { name: '60 minutes', base_minutes: 60, extension_minutes: 30, grace_minutes: 5, included_people: 4, resources: [0, 1] },
        { name: '90 minutes', base_minutes: 90, extension_minutes: 30, grace_minutes: 5, included_people: 4, resources: [0, 1] },
      ],
    },
  },
  party_venue: {
    label: 'Party and event rooms',
    description: 'Birthday parties, meeting and event rooms',
    terms: { resource: 'Room', resources: 'Rooms', people: 'Guests' },
    resourceMode: 'exclusive',
    starter: {
      resources: [{ name: 'Party room A', capacity: 30 }],
      packages: [
        { name: '2 hour party', base_minutes: 120, extension_minutes: 30, grace_minutes: 15, included_people: 15, resources: [0] },
        { name: '3 hour party', base_minutes: 180, extension_minutes: 30, grace_minutes: 15, included_people: 15, resources: [0] },
      ],
    },
  },
  gaming: {
    label: 'Gaming, VR and bowling',
    description: 'Bowling lanes, VR booths and gaming rooms',
    terms: { resource: 'Lane', resources: 'Lanes and booths', people: 'Players' },
    resourceMode: 'exclusive',
    starter: {
      resources: [
        { name: 'Lane 1', capacity: 6 },
        { name: 'Lane 2', capacity: 6 },
        { name: 'VR booth', capacity: 2 },
      ],
      packages: [
        { name: '30 minutes', base_minutes: 30, extension_minutes: 15, grace_minutes: 2, included_people: 2, resources: [0, 1, 2] },
        { name: '60 minutes', base_minutes: 60, extension_minutes: 15, grace_minutes: 5, included_people: 2, resources: [0, 1, 2] },
      ],
    },
  },
};

const VENUE_KEYS = Object.keys(VENUE_TYPES);

function normalizeStoredVenue(value) {
  const key = String(value || '').trim().toLowerCase();
  return VENUE_TYPES[key] ? key : null;
}

/** Validates the venue type sent with a new or changed tenant. Retail shops have none. */
function readVenueType(value, businessType) {
  const empty = value == null || String(value).trim() === '';
  if (businessType !== 'booking') {
    if (!empty) {
      throw Object.assign(new Error('venueType is only for booking businesses'), { status: 400 });
    }
    return null;
  }
  if (empty) return null;
  const key = String(value).trim().toLowerCase();
  if (!VENUE_TYPES[key]) {
    throw Object.assign(new Error(`venueType must be one of ${VENUE_KEYS.join(', ')}`), { status: 400 });
  }
  return key;
}

function readBookingMode(value, fallback = 'exclusive') {
  if (value == null || value === '') return fallback;
  const mode = String(value).trim().toLowerCase();
  if (!BOOKING_MODES.includes(mode)) {
    throw Object.assign(new Error('booking_mode must be exclusive or shared'), { status: 400 });
  }
  return mode;
}

/** What clients need to know about the venue: wording and checklist, not starter data. */
function venueProfile(meta) {
  const businessType = meta?.business_type ?? meta?.businessType;
  if (businessType !== 'booking') return null;
  const type = normalizeStoredVenue(meta?.venue_type ?? meta?.venueType);
  const venue = type ? VENUE_TYPES[type] : null;
  return {
    type,
    label: venue?.label || 'Booking',
    terms: { ...(venue?.terms || {}) },
    resourceMode: venue?.resourceMode || 'exclusive',
    checklist: [...CHECKLIST],
  };
}

function venueCatalogue() {
  return VENUE_KEYS.map((key) => ({
    key,
    label: VENUE_TYPES[key].label,
    description: VENUE_TYPES[key].description,
  }));
}

function starterFor(type) {
  const key = normalizeStoredVenue(type);
  return key ? VENUE_TYPES[key].starter : null;
}

function defaultBookingMode(type) {
  const key = normalizeStoredVenue(type);
  return key ? VENUE_TYPES[key].resourceMode : 'exclusive';
}

function isEventVenue(type) {
  const key = normalizeStoredVenue(type);
  return key === 'play_area' || key === 'party_venue';
}

/** Party rooms and gaming lanes can take a booking deposit. Play areas and sports courts do not. */
function usesBookingAdvance(type) {
  const key = normalizeStoredVenue(type);
  return key === 'party_venue' || key === 'gaming';
}

module.exports = {
  BOOKING_MODES,
  CHECKLIST,
  VENUE_TYPES,
  VENUE_KEYS,
  normalizeStoredVenue,
  readVenueType,
  readBookingMode,
  venueProfile,
  venueCatalogue,
  starterFor,
  defaultBookingMode,
  isEventVenue,
  usesBookingAdvance,
};
