/**
 * Paid plan feature keys. Super admin ticks these on a plan.
 * A plan with no features list (missing or empty) allows every key.
 * Later cards register new keys here so a plan can turn them on or off.
 */
const FEATURES = {
  INSTALLMENTS: 'installments',
  PROMOTIONS: 'promotions',
  EXPENSES: 'expenses',
  PROFIT_REPORTS: 'profitReports',
  ACTIVITY_LOG: 'activityLog',
  APPROVALS: 'approvals',
  ACCOUNTANT_ROLE: 'accountantRole',
  EVENT_BOOKINGS: 'eventBookings',
  BOOKING_STOCK: 'bookingStock',
};

const FEATURE_CATALOG = [
  { key: FEATURES.INSTALLMENTS, name: 'Installments' },
  { key: FEATURES.PROMOTIONS, name: 'Promotions' },
  { key: FEATURES.EXPENSES, name: 'Expenses' },
  { key: FEATURES.PROFIT_REPORTS, name: 'Profit reports' },
  { key: FEATURES.ACTIVITY_LOG, name: 'Activity log' },
  { key: FEATURES.APPROVALS, name: 'Approvals' },
  { key: FEATURES.ACCOUNTANT_ROLE, name: 'Accountant role' },
  { key: FEATURES.EVENT_BOOKINGS, name: 'Event bookings' },
  { key: FEATURES.BOOKING_STOCK, name: 'Booking stock sales' },
];

const FEATURE_KEYS = FEATURE_CATALOG.map((item) => item.key);

function isFeatureKey(key) {
  return FEATURE_KEYS.includes(key);
}

/** Keep only known keys, unique, in catalog order. Unknown keys are dropped. */
function sanitizeFeatures(value) {
  if (value === undefined) return undefined;
  if (value === null) return [];
  if (!Array.isArray(value)) {
    const err = new Error('features must be a list of feature keys');
    err.status = 400;
    throw err;
  }
  const wanted = new Set(value.map((item) => String(item)));
  return FEATURE_KEYS.filter((key) => wanted.has(key));
}

module.exports = {
  FEATURES,
  FEATURE_CATALOG,
  FEATURE_KEYS,
  isFeatureKey,
  sanitizeFeatures,
};
