const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const bookingRepository = require('../repositories/dynamodb/bookingDynamoRepository');
const { resolveTenantId } = require('../utils/tenant');
const { readQuestions } = require('../utils/packageQuestions');
const { getAuthRepository } = require('../repositories/factory');
const { usesBookingAdvance } = require('../config/venueTypes');

function fail(res, error) {
  const status = error.status || 500;
  if (status >= 500) console.error('Package error:', error);
  return res.status(status).json({ error: error.message || 'Server error' });
}

function money(value, label, fallback) {
  if (value == null || value === '') {
    if (fallback != null) return Number(fallback) || 0;
    throw Object.assign(new Error(`${label} is required`), { status: 400 });
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw Object.assign(new Error(`${label} must be zero or more`), { status: 400 });
  }
  return Math.round(number * 100) / 100;
}

function whole(value, label, min, fallback) {
  if (value == null || value === '') {
    if (fallback != null) return fallback;
    throw Object.assign(new Error(`${label} is required`), { status: 400 });
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < min) {
    throw Object.assign(new Error(`${label} must be at least ${min}`), { status: 400 });
  }
  return number;
}

function readPackage(body, existing) {
  const name = String(body.name ?? existing?.name ?? '').trim();
  if (!name) throw Object.assign(new Error('Package name is required'), { status: 400 });
  const resourceIds = body.resource_ids ?? body.resourceIds ?? existing?.resource_ids ?? [];
  if (!Array.isArray(resourceIds) || resourceIds.length === 0) {
    throw Object.assign(new Error('Choose at least one resource'), { status: 400 });
  }
  const active = body.is_active ?? body.isActive;
  const advancePercent = whole(
    body.advance_percent ?? body.advancePercent,
    'advance_percent',
    0,
    existing?.advance_percent ?? 25
  );
  if (advancePercent > 100) {
    throw Object.assign(new Error('advance_percent must be 100 or less'), { status: 400 });
  }
  return {
    name,
    base_minutes: whole(body.base_minutes ?? body.baseMinutes, 'base_minutes', 1, existing?.base_minutes),
    base_price: money(body.base_price ?? body.basePrice, 'base_price', existing?.base_price),
    extension_minutes: whole(
      body.extension_minutes ?? body.extensionMinutes,
      'extension_minutes',
      1,
      existing?.extension_minutes
    ),
    extension_price: money(body.extension_price ?? body.extensionPrice, 'extension_price', existing?.extension_price),
    grace_minutes: whole(body.grace_minutes ?? body.graceMinutes, 'grace_minutes', 0, existing?.grace_minutes ?? 5),
    included_people: whole(body.included_people ?? body.includedPeople, 'included_people', 1, existing?.included_people ?? 1),
    price_per_extra_person: money(
      body.price_per_extra_person ?? body.pricePerExtraPerson,
      'price_per_extra_person',
      existing?.price_per_extra_person ?? 0
    ),
    resource_ids: resourceIds.map(String),
    book_whole: body.book_whole != null || body.bookWhole != null
      ? Boolean(body.book_whole ?? body.bookWhole)
      : existing?.book_whole === true,
    advance_percent: advancePercent,
    questions: readQuestions(body.questions, existing?.questions),
    is_active: active == null ? existing?.is_active !== false : Boolean(active),
    starter: false,
  };
}

async function packageForTenant(tenantId, body, existing) {
  const data = readPackage(body, existing);
  const meta = await getAuthRepository().getTenantMeta(tenantId);
  if (!usesBookingAdvance(meta?.venue_type)) data.advance_percent = 0;
  return data;
}

exports.list = async (req, res) => {
  try {
    res.json(await packageRepository.getAll(resolveTenantId(req)));
  } catch (error) {
    fail(res, error);
  }
};

exports.create = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const created = await packageRepository.create(tenantId, await packageForTenant(tenantId, req.body));
    res.status(201).json(created);
  } catch (error) {
    fail(res, error);
  }
};

exports.update = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const existing = await packageRepository.getById(tenantId, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Package not found' });
    res.json(await packageRepository.update(tenantId, req.params.id, await packageForTenant(tenantId, req.body, existing)));
  } catch (error) {
    fail(res, error);
  }
};

exports.remove = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const existing = await packageRepository.getById(tenantId, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Package not found' });
    const bookings = await bookingRepository.list(tenantId);
    const used = bookings.some(
      (booking) =>
        String(booking.package_id) === String(existing.id) &&
        (booking.status === 'pending' || booking.status === 'reserved' || booking.status === 'checked_in')
    );
    if (used) return res.status(400).json({ error: 'This package is on an open booking' });
    await packageRepository.delete(tenantId, req.params.id);
    res.json({ message: 'Package deleted' });
  } catch (error) {
    fail(res, error);
  }
};
