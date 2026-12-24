/**
 * A business type is a preset of modules. Screens check modules, never the type name,
 * so a booking shop can add retail stock later without new conditions everywhere.
 * A missing type is retail: existing shops keep the current POS.
 */

const { normalizeStoredVenue } = require('./venueTypes');

const BUSINESS_TYPES = ['retail', 'booking'];

const MODULES = {
  inventory: 'inventory',
  retailPos: 'retailPos',
  installments: 'installments',
  promotions: 'promotions',
  bookings: 'bookings',
  sessions: 'sessions',
};

/** Optional modules a shop can add on top of its preset. retailPos follows inventory. */
const ADDON_MODULES = ['inventory'];

const PRESETS = {
  retail: ['inventory', 'retailPos', 'installments', 'promotions'],
  booking: ['promotions', 'bookings', 'sessions'],
};

function normalizeStoredType(value) {
  const type = String(value || '').trim().toLowerCase();
  return PRESETS[type] ? type : 'retail';
}

function readBusinessType(value) {
  if (value == null || String(value).trim() === '') return 'retail';
  const type = String(value).trim().toLowerCase();
  if (!PRESETS[type]) {
    throw Object.assign(new Error('businessType must be retail or booking'), { status: 400 });
  }
  return type;
}

function sanitizeAddons(list) {
  if (!Array.isArray(list)) return [];
  const allowed = new Set(ADDON_MODULES);
  return [...new Set(list.map((item) => String(item)))].filter((key) => allowed.has(key));
}

function resolveModules(meta) {
  const type = normalizeStoredType(meta?.business_type ?? meta?.businessType);
  const modules = new Set(PRESETS[type]);
  if (sanitizeAddons(meta?.enabled_modules ?? meta?.enabledModules).includes('inventory')) {
    modules.add('inventory');
    modules.add('retailPos');
  }
  return [...modules];
}

function tenantModuleView(meta) {
  const businessType = normalizeStoredType(meta?.business_type ?? meta?.businessType);
  const enabledModules = sanitizeAddons(meta?.enabled_modules ?? meta?.enabledModules);
  const venueType = businessType === 'booking'
    ? normalizeStoredVenue(meta?.venue_type ?? meta?.venueType)
    : null;
  return {
    businessType,
    business_type: businessType,
    venueType,
    venue_type: venueType,
    enabled_modules: enabledModules,
    modules: resolveModules({ business_type: businessType, enabled_modules: enabledModules }),
  };
}

module.exports = {
  BUSINESS_TYPES,
  MODULES,
  ADDON_MODULES,
  PRESETS,
  normalizeStoredType,
  readBusinessType,
  sanitizeAddons,
  resolveModules,
  tenantModuleView,
};
