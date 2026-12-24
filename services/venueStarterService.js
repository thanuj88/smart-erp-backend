const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const { starterFor, defaultBookingMode, usesBookingAdvance } = require('../config/venueTypes');
const { defaultOpeningHours } = require('../utils/bookingSlots');

/**
 * Gives a new booking shop sample resources and packages for its venue type, so the
 * calendar is not empty on day one. Prices start at zero and every item is marked
 * `starter` until the owner edits it, which the setup checklist reads.
 * Does nothing when the shop already has resources, so it is safe to call again.
 */
async function seedStarter(tenantId, venueType) {
  const starter = starterFor(venueType);
  if (!starter) return { resources: 0, packages: 0 };
  const existing = await resourceRepository.getAll(tenantId);
  if (existing.length) return { resources: 0, packages: 0 };

  const mode = defaultBookingMode(venueType);
  const created = [];
  for (const resource of starter.resources) {
    created.push(
      await resourceRepository.create(tenantId, {
        name: resource.name,
        capacity: resource.capacity,
        booking_mode: resource.booking_mode || mode,
        opening_hours: defaultOpeningHours(),
        is_active: true,
        starter: true,
      })
    );
  }

  let packages = 0;
  for (const pkg of starter.packages) {
    await packageRepository.create(tenantId, {
      name: pkg.name,
      base_minutes: pkg.base_minutes,
      base_price: 0,
      extension_minutes: pkg.extension_minutes,
      extension_price: 0,
      grace_minutes: pkg.grace_minutes ?? 5,
      included_people: pkg.included_people ?? 1,
      price_per_extra_person: 0,
      resource_ids: pkg.resources.map((index) => String(created[index].id)),
      advance_percent: usesBookingAdvance(venueType) ? 25 : 0,
      is_active: true,
      starter: true,
    });
    packages += 1;
  }
  return { resources: created.length, packages };
}

/** Seeding is a convenience: a failure must not undo the sign-up. */
async function seedStarterSafely(tenantId, businessType, venueType) {
  if (businessType !== 'booking' || !venueType) return null;
  try {
    return await seedStarter(tenantId, venueType);
  } catch (error) {
    console.error('Starter data failed for tenant', tenantId, error.message);
    return null;
  }
}

module.exports = { seedStarter, seedStarterSafely };
