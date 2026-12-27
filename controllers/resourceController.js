const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const bookingRepository = require('../repositories/dynamodb/bookingDynamoRepository');
const { resourceIdsAfterRemoval } = require('../utils/packageResources');
const { resolveTenantId } = require('../utils/tenant');
const { normalizeOpeningHours } = require('../utils/bookingSlots');
const { getAuthRepository } = require('../repositories/factory');
const { readBookingMode, defaultBookingMode } = require('../config/venueTypes');
const planQuotaService = require('../services/planQuotaService');

function fail(res, error) {
  const status = error.status || error.statusCode || 500;
  if (status >= 500) console.error('Resource error:', error);
  return res.status(status).json({ error: error.message || 'Server error' });
}

function hasOpenBooking(bookings, resourceId) {
  return bookings.some(
    (booking) =>
      String(booking.resource_id) === String(resourceId) &&
      (booking.status === 'pending' || booking.status === 'reserved' || booking.status === 'checked_in')
  );
}

async function venueDefaultMode(tenantId) {
  const meta = await getAuthRepository().getTenantMeta(tenantId);
  return defaultBookingMode(meta?.venue_type);
}

function readResource(body, existing, fallbackMode = 'exclusive') {
  const name = String(body.name ?? existing?.name ?? '').trim();
  if (!name) {
    throw Object.assign(new Error('Zone name is required'), { status: 400 });
  }
  const capacity = Number(body.capacity ?? existing?.capacity ?? 1);
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw Object.assign(new Error('capacity must be at least 1'), { status: 400 });
  }
  const openingHours = normalizeOpeningHours(
    body.opening_hours !== undefined || body.openingHours !== undefined
      ? body.opening_hours ?? body.openingHours
      : existing?.opening_hours
  );
  const active = body.is_active ?? body.isActive;
  return {
    name,
    capacity,
    booking_mode: readBookingMode(body.booking_mode ?? body.bookingMode, existing?.booking_mode || fallbackMode),
    opening_hours: openingHours,
    is_active: active == null ? existing?.is_active !== false : Boolean(active),
    starter: false,
  };
}

exports.list = async (req, res) => {
  try {
    res.json(await resourceRepository.getAll(resolveTenantId(req)));
  } catch (error) {
    fail(res, error);
  }
};

exports.create = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    await planQuotaService.assertCanAddResource(tenantId);
    const data = readResource(req.body, null, await venueDefaultMode(tenantId));
    const resource = await resourceRepository.create(tenantId, data);
    res.status(201).json(resource);
  } catch (error) {
    fail(res, error);
  }
};

exports.update = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const existing = await resourceRepository.getById(tenantId, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Zone not found' });
    const data = readResource(req.body, existing);
    const previousMode = existing.booking_mode || 'exclusive';
    if (data.booking_mode !== previousMode || (data.booking_mode === 'shared' && data.capacity < existing.capacity)) {
      const bookings = await bookingRepository.list(tenantId);
      if (hasOpenBooking(bookings, existing.id)) {
        return res.status(400).json({
          error: 'Finish or cancel the open bookings on this zone before changing how it is shared or lowering its capacity',
        });
      }
    }
    const resource = await resourceRepository.update(tenantId, req.params.id, data);
    res.json(resource);
  } catch (error) {
    fail(res, error);
  }
};

exports.remove = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const existing = await resourceRepository.getById(tenantId, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Zone not found' });
    const bookings = await bookingRepository.list(tenantId);
    if (hasOpenBooking(bookings, existing.id)) {
      return res.status(400).json({ error: 'This zone still has a booking' });
    }
    const [packages, resources] = await Promise.all([
      packageRepository.getAll(tenantId),
      resourceRepository.getAll(tenantId),
    ]);
    const remaining = resources
      .filter((resource) => String(resource.id) !== String(existing.id) && resource.is_active !== false)
      .map((resource) => String(resource.id));
    for (const pkg of packages) {
      const next = resourceIdsAfterRemoval(pkg, existing.id, remaining);
      if (!next) continue;
      await packageRepository.update(tenantId, pkg.id, { resource_ids: next });
    }
    await resourceRepository.delete(tenantId, req.params.id);
    res.json({ message: 'Zone deleted' });
  } catch (error) {
    fail(res, error);
  }
};
