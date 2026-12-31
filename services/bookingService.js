const resourceRepository = require('../repositories/dynamodb/resourceDynamoRepository');
const packageRepository = require('../repositories/dynamodb/packageDynamoRepository');
const bookingRepository = require('../repositories/dynamodb/bookingDynamoRepository');
const productRepository = require('../repositories/dynamodb/productDynamoRepository');
const customerRepository = require('../repositories/dynamodb/customerDynamoRepository');
const { getOrderRepository, getAuthRepository } = require('../repositories/factory');
const { resolveModules } = require('../config/businessTypes');
const { isEventVenue, usesBookingAdvance } = require('../config/venueTypes');
const { priceSession } = require('../utils/sessionPricing');
const { applyPackageRates } = require('../utils/salePricing');
const promotionService = require('./promotionService');
const {
  addMinutes,
  parseWall,
  slotKeys,
  BOOKING_SLOT_MINUTES,
  assertWithinHours,
  timestampAtOffset,
  wallFromInstant,
} = require('../utils/bookingSlots');
const { mergeInstallmentLines } = require('../utils/installmentLines');
const { readAnswers } = require('../utils/packageQuestions');
const { holdUntil, randomCheckinCode, allCheckinCodes, isHeld } = require('../utils/checkinCode');
const { matchApprover, PIN_REJECTED, DEFAULT_DISCOUNT_LIMITS } = require('../utils/discountPolicy');
const tenantSettingsService = require('./tenantSettingsService');
const { cancelChargeRequired } = require('../utils/cancelGrace');
const { packageSoldOnResource } = require('../utils/packageResources');
const customerService = require('./customerService');
const bcrypt = require('bcryptjs');

const OPEN_STATUSES = new Set(['pending', 'reserved', 'checked_in']);
const WAITING_STATUSES = new Set(['pending', 'reserved']);
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function bad(message, status = 400, extra) {
  return Object.assign(new Error(message), { status, ...extra });
}

function asMoney(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw bad(`${label} must be zero or more`);
  return Math.round(number * 100) / 100;
}

function asWhole(value, label, min) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min) throw bad(`${label} must be at least ${min}`);
  return number;
}

function requiredAdvance(price, percent) {
  const cents = Math.round((Number(price) || 0) * 100);
  const share = Number(percent);
  if (cents <= 0 || !Number.isFinite(share) || share <= 0) return 0;
  return Math.ceil((cents * share) / 100) / 100;
}

function advancePercentOf(pkg) {
  const value = Number(pkg?.advance_percent);
  return Number.isFinite(value) && value >= 0 ? value : 25;
}

function textField(value, max) {
  return String(value || '').trim().slice(0, max);
}

function manualCount(booking) {
  return (booking.extensions || []).filter((entry) => !entry.auto).length;
}

function autoCount(booking) {
  return (booking.extensions || []).filter((entry) => entry.auto).length;
}

async function loadPromotions(tenantId) {
  return promotionService.getActive(tenantId);
}

function pricingInput(booking, checkedOutAt, promotions = []) {
  const rates = applyPackageRates(booking, promotions);
  return {
    basePrice: rates.basePrice,
    people: booking.people,
    includedPeople: booking.included_people,
    pricePerExtraPerson: rates.pricePerExtraPerson,
    extensionPrice: rates.extensionPrice,
    extensionMinutes: booking.extension_minutes,
    graceMinutes: booking.grace_minutes,
    plannedEndsAt: booking.planned_ends_at,
    checkedOutAt,
    manualExtensions: manualCount(booking),
  };
}

function billedAutoBlocks(booking, checkedOutAt, promotions = []) {
  const priced = priceSession(pricingInput(booking, checkedOutAt, promotions));
  const suppressed = Math.max(0, Number(booking.suppressed_auto_blocks) || 0);
  return {
    priced,
    autoBlocks: Math.max(0, priced.overtimeBlocks - suppressed),
  };
}

function chargeFor(booking, checkedOutAt, promotions = []) {
  const { priced, autoBlocks } = billedAutoBlocks(booking, checkedOutAt, promotions);
  const rates = applyPackageRates(booking, promotions);
  const extension = Number(rates.extensionPrice) || 0;
  const removed = Math.max(0, priced.overtimeBlocks - autoBlocks);
  return {
    ...priced,
    overtimeBlocks: autoBlocks,
    overtimeAmount: Math.round(autoBlocks * extension * 100) / 100,
    charge: Math.round((priced.charge - removed * extension) * 100) / 100,
    promotion: rates.promotion,
  };
}

function remainingMinutes(booking, nowMs) {
  if (booking.status !== 'checked_in' || !booking.planned_ends_at) return null;
  return Math.ceil((Date.parse(booking.planned_ends_at) - nowMs) / 60000);
}

function badgeFor(booking, nowMs) {
  const remaining = remainingMinutes(booking, nowMs);
  if (remaining == null) return null;
  if (remaining <= 0) return 'overdue';
  if (remaining <= 10) return 'ending_soon';
  return null;
}

function decorate(booking, now = new Date(), promotions = []) {
  const nowMs = now.getTime();
  const quote = booking.status === 'checked_in' || booking.status === 'completed'
    ? chargeFor(booking, booking.checked_out_at || now.toISOString(), promotions)
    : chargeFor({ ...booking, extensions: booking.extensions || [] }, booking.planned_ends_at, promotions);
  return {
    ...booking,
    extensions: booking.extensions || [],
    remaining_minutes: remainingMinutes(booking, nowMs),
    badge: badgeFor(booking, nowMs),
    charge_preview: quote.charge,
    overtime_blocks: quote.overtimeBlocks,
    promotion_id: quote.promotion?.id || null,
    promotion_percent: quote.promotion ? Number(quote.promotion.percent) || 0 : 0,
    charge_breakdown: {
      base_price: quote.basePrice,
      extra_people: quote.extraPeople,
      extra_people_amount: quote.extraPeopleAmount,
      manual_extensions: quote.manualExtensions,
      manual_amount: quote.manualAmount,
      overtime_blocks: quote.overtimeBlocks,
      overtime_amount: quote.overtimeAmount,
      charge: quote.charge,
    },
  };
}

async function decorateBooking(tenantId, booking, now = new Date()) {
  return decorate(booking, now, await loadPromotions(tenantId));
}

/** Shared resources count people per slot (SLOTCAP#); exclusive ones lock the slot (SLOT#). */
function lockKeys(booking, from, to) {
  const keys = slotKeys(booking.resource_id, from, to, booking.slot_minutes).map((slot) => slot.sk);
  if (booking.booking_mode !== 'shared') return keys;
  return keys.map((sk) => sk.replace(/^SLOT#/, 'SLOTCAP#'));
}

async function loadSetup(tenantId) {
  const [resources, packages] = await Promise.all([
    resourceRepository.getAll(tenantId),
    packageRepository.getAll(tenantId),
  ]);
  return { resources, packages, slotMinutes: BOOKING_SLOT_MINUTES };
}

function activeResource(resources, id, { allowInactive = false } = {}) {
  const resource = resources.find((item) => String(item.id) === String(id));
  if (!resource) throw bad('Zone not found', 404);
  if (!allowInactive && resource.is_active === false) throw bad('This zone is inactive', 400);
  return resource;
}

function activePackage(packages, id) {
  const pkg = packages.find((item) => String(item.id) === String(id));
  if (!pkg || pkg.is_active === false) throw bad('Package not found', 404);
  return pkg;
}

async function syncAutoExtensions(tenantId, booking, nowIso) {
  if (booking.status !== 'checked_in') return booking;
  const { autoBlocks } = billedAutoBlocks(booking, nowIso);
  const existing = (booking.extensions || []).filter((entry) => entry.auto);
  if (existing.length === autoBlocks) return booking;

  let extensions = booking.extensions || [];
  let slotSks = booking.slot_sks || [];
  if (existing.length > autoBlocks) {
    const keep = existing.slice(0, autoBlocks);
    const dropped = existing.slice(autoBlocks);
    const droppedSks = new Set(dropped.flatMap((entry) => entry.slot_sks || []));
    extensions = extensions.filter((entry) => !entry.auto).concat(keep);
    slotSks = slotSks.filter((sk) => !droppedSks.has(sk));
    return bookingRepository.replaceSlots(tenantId, booking, { extensions }, slotSks);
  }

  const additions = [];
  const newSks = [];
  for (let index = existing.length; index < autoBlocks; index += 1) {
    const from = addMinutes(booking.planned_ends_at, index * booking.extension_minutes);
    const to = addMinutes(booking.planned_ends_at, (index + 1) * booking.extension_minutes);
    const keys = lockKeys(booking, from, to);
    additions.push({
      at: nowIso,
      minutes: booking.extension_minutes,
      price: booking.extension_price,
      auto: true,
      slot_sks: keys,
    });
    newSks.push(...keys);
  }
  try {
    return await bookingRepository.replaceSlots(
      tenantId,
      booking,
      { extensions: extensions.concat(additions) },
      [...slotSks, ...newSks]
    );
  } catch (error) {
    if (error.status !== 409) throw error;
    const unlocked = additions.map((entry) => ({ ...entry, slot_sks: [], unlocked: true }));
    return bookingRepository.replaceSlots(
      tenantId,
      booking,
      { extensions: extensions.concat(unlocked) },
      slotSks
    );
  }
}

async function verifyManagerPin(tenantId, user, managerPin) {
  const planAccessService = require('./planAccessService');
  const { FEATURES } = require('../config/features');
  await planAccessService.assertTenantHasFeature(tenantId, FEATURES.APPROVALS);
  const users = await getAuthRepository().users.queryByTenant(tenantId);
  const approver = await matchApprover({
    pin: managerPin,
    users,
    limits: DEFAULT_DISCOUNT_LIMITS,
    requiredPercent: 0,
    sellerId: user?.id,
    comparePin: (pin, hash) => bcrypt.compare(String(pin), String(hash)),
  });
  if (!approver) throw bad(PIN_REJECTED, 400);
  return approver;
}

async function customerFields(tenantId, customerId) {
  if (customerId == null || customerId === '') {
    return { customer_id: null, customer_name: null, customer_phone: null };
  }
  const customer = await customerRepository.getById(tenantId, customerId);
  if (!customer) throw bad('Customer not found', 404);
  return {
    customer_id: String(customer.id),
    customer_name: customer.name || null,
    customer_phone: customer.phone || null,
  };
}

async function customerFromInput(tenantId, input) {
  const customer = await customerFields(tenantId, input.customerId ?? input.customer_id);
  const guestName = textField(input.customerName || input.customer_name, 80);
  const guestPhone = textField(input.customerPhone || input.customer_phone || input.phone, 30);
  if (!customer.customer_id && guestPhone) {
    const found = await customerService.lookupByPhone(tenantId, guestPhone);
    if (found) {
      customer.customer_id = String(found.id);
      customer.customer_name = found.name || guestName || null;
      customer.customer_phone = found.phone || guestPhone;
    }
  }
  if (!customer.customer_id && guestName) customer.customer_name = guestName;
  if (!customer.customer_phone && guestPhone) customer.customer_phone = guestPhone;
  if (guestName && !customer.customer_name) customer.customer_name = guestName;
  return customer;
}

function wantsListedCustomer(input) {
  return input.addCustomer === true || input.add_customer === true;
}

async function listCustomerFromBooking(tenantId, customer, { walkIn, eventVenue }) {
  if (!customer.customer_name) {
    throw bad(walkIn ? 'Guest name is required' : eventVenue ? 'Parent / customer is required' : 'Customer is required');
  }
  if (!customer.customer_phone) throw bad('Phone is required');
  if (customer.customer_id) return customer;
  try {
    const created = await customerService.create(tenantId, {
      name: customer.customer_name,
      phone: customer.customer_phone,
    });
    return {
      customer_id: String(created.id),
      customer_name: created.name || customer.customer_name,
      customer_phone: created.phone || customer.customer_phone,
    };
  } catch (error) {
    if (error.status === 409) {
      const found = await customerService.lookupByPhone(tenantId, customer.customer_phone);
      if (found) {
        return {
          customer_id: String(found.id),
          customer_name: found.name || customer.customer_name,
          customer_phone: found.phone || customer.customer_phone,
        };
      }
    }
    throw error;
  }
}

async function assertEventGap(tenantId, resourceId, startsAt, endsAt, exceptId = null) {
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  const gap = 60 * 60 * 1000;
  const rows = await bookingRepository.list(tenantId);
  const clash = rows.find((booking) => {
    if (exceptId && String(booking.id) === String(exceptId)) return false;
    if (!OPEN_STATUSES.has(booking.status)) return false;
    if (String(booking.resource_id) !== String(resourceId)) return false;
    if (!(booking.book_whole || booking.exclusive)) return false;
    const otherStart = Date.parse(booking.starts_at);
    const otherEnd = Date.parse(booking.planned_ends_at);
    return otherStart < end + gap && otherEnd > start - gap;
  });
  if (!clash) return;
  throw bad(`Leave 1 hour between events. ${clash.child_name || clash.customer_name || 'Another event'} is already booked then.`);
}

function bookingHoldsWindow(booking, from, to, now, holdLate = true) {
  if (!OPEN_STATUSES.has(booking.status)) return false;
  const start = Date.parse(
    booking.status === 'checked_in'
      ? (booking.checked_in_at || booking.starts_at)
      : booking.starts_at
  );
  let end = Date.parse(booking.planned_ends_at);
  if (booking.status === 'checked_in' && Number.isFinite(now)) {
    end = Math.max(end, now);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  if (start < to && end > from) return true;
  if (booking.status === 'checked_in' && Number.isFinite(now) && from >= now) {
    const offset = parseWall(booking.checked_in_at || booking.starts_at).offsetMinutes;
    if (wallFromInstant(from, offset).date === wallFromInstant(now, offset).date) return true;
  }
  if (!holdLate || !WAITING_STATUSES.has(booking.status) || start > now || from > now || to <= now) {
    return false;
  }
  const bookingOffset = parseWall(booking.starts_at).offsetMinutes;
  return wallFromInstant(from, bookingOffset).date === parseWall(booking.starts_at).date;
}

function heldPeople(booking, resource) {
  const capacity = Number(resource.capacity) || Number(booking.capacity) || 0;
  const exclusive = resource.booking_mode !== 'shared' || booking.book_whole || booking.exclusive;
  if (exclusive) return capacity || Number(booking.slot_people) || Number(booking.people) || 0;
  return Number(booking.slot_people ?? booking.people) || 0;
}

const CLOSED_STATUSES = new Set(['completed', 'cancelled', 'no_show']);

async function releaseClosedSlots(tenantId) {
  const rows = await bookingRepository.list(tenantId);
  for (const booking of rows) {
    if (!CLOSED_STATUSES.has(booking.status)) continue;
    if (!(booking.slot_sks || []).length) continue;
    await bookingRepository.replaceSlots(tenantId, booking, {}, []);
  }
}

async function assertWindowCapacity(tenantId, resource, startsAt, endsAt, slotPeople, now, holdLate = true, exceptId = null) {
  const from = Date.parse(startsAt);
  const to = Date.parse(endsAt);
  const nowMs = now.getTime();
  const holding = (await bookingRepository.list(tenantId)).filter((booking) => (
    (!exceptId || String(booking.id) !== String(exceptId)) &&
    String(booking.resource_id) === String(resource.id) && bookingHoldsWindow(booking, from, to, nowMs, holdLate)
  ));
  const capacity = Number(resource.capacity) || slotPeople;
  if (resource.booking_mode !== 'shared') {
    if (holding.length) throw bad('That time is already booked', 409);
    return;
  }
  const used = holding.reduce((sum, booking) => sum + heldPeople(booking, resource), 0);
  const left = Math.max(0, capacity - used);
  if (slotPeople > left) {
    const places = left === 1 ? '1 place is left' : `${left} places are left`;
    throw bad(`That time is full. ${places}.`, 409, { available: left, capacity });
  }
}

function overlapsDate(booking, date) {
  if (!date) return true;
  if (booking.service_date === date) return true;
  if (!booking.planned_ends_at) return false;
  try {
    return parseWall(booking.planned_ends_at).date === date;
  } catch {
    return false;
  }
}

function spanDates(booking) {
  const start = booking.service_date;
  if (!start) return null;
  let end = start;
  if (booking.planned_ends_at) {
    try {
      end = parseWall(booking.planned_ends_at).date;
    } catch {
      end = start;
    }
  }
  return { start, end };
}

function overlapsRange(booking, from, to) {
  const span = spanDates(booking);
  if (!span) return false;
  return span.start <= to && span.end >= from;
}

async function listBookings(tenantId, date, now = new Date(), range = {}) {
  const rows = await bookingRepository.list(tenantId);
  const from = range?.from || null;
  const to = range?.to || null;
  const selected = rows.filter((booking) => {
    if (date) return overlapsDate(booking, date);
    if (from && to) return overlapsRange(booking, from, to);
    return true;
  });
  const synced = [];
  for (const booking of selected) {
    if (booking.status === 'checked_in') {
      synced.push(await syncAutoExtensions(tenantId, booking, now.toISOString()));
    } else {
      synced.push(booking);
    }
  }
  const promotions = await loadPromotions(tenantId);
  return synced.map((booking) => decorate(booking, now, promotions));
}

async function getBookingReceiptNumbers(tenantId, booking) {
  const sales = await getOrderRepository().queryByTenant(tenantId, {
    filter: (sale) => String(sale.booking_id || '') === String(booking.id),
  });
  const receipts = new Map();
  for (const sale of sales) {
    const orderNumber = String(sale.order_number || '').trim();
    if (!orderNumber) continue;
    const saleDate = String(sale.sale_date || '');
    const existingDate = receipts.get(orderNumber);
    if (existingDate === undefined || (saleDate && (!existingDate || saleDate < existingDate))) {
      receipts.set(orderNumber, saleDate);
    }
  }
  const finalOrderNumber = String(booking.order_number || '').trim();
  if (finalOrderNumber && !receipts.has(finalOrderNumber)) {
    receipts.set(finalOrderNumber, String(booking.checked_out_at || ''));
  }
  return [...receipts.entries()]
    .sort(([leftNumber, leftDate], [rightNumber, rightDate]) => {
      if (leftDate !== rightDate) {
        if (!leftDate) return 1;
        if (!rightDate) return -1;
        return leftDate.localeCompare(rightDate);
      }
      return leftNumber.localeCompare(rightNumber);
    })
    .map(([orderNumber]) => orderNumber);
}

async function getBooking(tenantId, id, now = new Date()) {
  const booking = await bookingRepository.getById(tenantId, id);
  if (!booking) return null;
  const synced = booking.status === 'checked_in'
    ? await syncAutoExtensions(tenantId, booking, now.toISOString())
    : booking;
  const decorated = await decorateBooking(tenantId, synced, now);
  return {
    ...decorated,
    receipt_numbers: await getBookingReceiptNumbers(tenantId, synced),
  };
}

async function assignCheckinCode(tenantId, bookingId, now = new Date()) {
  const nowIso = now.toISOString();
  const availableAt = holdUntil(now);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const code = randomCheckinCode();
    if (await bookingRepository.claimCheckinCode(tenantId, code, bookingId, nowIso, availableAt)) {
      return { checkin_code: code, checkin_code_until: availableAt };
    }
  }

  const held = new Set(
    (await bookingRepository.listCheckinCodes(tenantId))
      .filter((row) => isHeld(row, nowIso))
      .map((row) => row.code)
  );
  const free = allCheckinCodes().find((code) => !held.has(code));
  if (!free) throw bad('No check-in numbers are free right now', 409);
  if (!(await bookingRepository.claimCheckinCode(tenantId, free, bookingId, nowIso, availableAt))) {
    throw bad('Could not assign a check-in number', 409);
  }
  return { checkin_code: free, checkin_code_until: availableAt };
}

function bookingPaymentLine(booking, amount, paymentMethod, label) {
  return {
    lineType: 'service',
    name: `${booking.package_name || 'Booking'} ${label}`,
    unitPrice: amount,
    quantity: 1,
    bookingId: booking.id,
    categoryName: 'Bookings',
    paymentMethod,
  };
}

async function recordBookingPayment(tenantId, user, booking, amount, paymentMethod, idempotencyKey, label) {
  return getOrderRepository().processCashSale(tenantId, user, {
    lines: [bookingPaymentLine(booking, amount, paymentMethod, label)],
    idempotencyKey,
    customerId: booking.customer_id,
    customerName: booking.customer_name,
    customerPhone: booking.customer_phone,
    taxMode: 'inclusive',
  });
}

async function createBooking(tenantId, input, now = new Date(), user = null) {
  const setup = await loadSetup(tenantId);
  const walkIn = input.walkIn === true || input.walk_in === true;
  const eventBooking = input.eventBooking === true || input.event_booking === true;
  if (eventBooking) {
    const planAccessService = require('./planAccessService');
    const { FEATURES } = require('../config/features');
    await planAccessService.assertTenantHasFeature(tenantId, FEATURES.EVENT_BOOKINGS);
  }
  const pkg = activePackage(setup.packages, input.packageId || input.package_id);
  const linked = (pkg.resource_ids || []).map(String);
  const liveLinked = linked.find((id) => setup.resources.some((item) => String(item.id) === id));
  const requestedResource = input.resourceId || input.resource_id || liveLinked || '';
  const resource = activeResource(setup.resources, requestedResource, { allowInactive: walkIn });
  if (!packageSoldOnResource(pkg, resource.id, setup.resources)) {
    throw bad('This package is not sold on that zone');
  }

  const childCount = input.childCount ?? input.child_count;
  const adultCount = input.adultCount ?? input.adult_count;
  const countedPeople = childCount != null || adultCount != null
    ? (Number(childCount) || 0) + (Number(adultCount) || 0)
    : null;
  const people = asWhole(countedPeople ?? input.people ?? pkg.included_people ?? 1, 'people', 1);
  const capacity = Number(resource.capacity) || people;
  if (people > capacity) {
    throw bad('This zone cannot take that many people');
  }
  const venueType = eventBooking
    ? (await getAuthRepository().getTenantMeta(tenantId))?.venue_type
    : null;
  const eventVenue = eventBooking && isEventVenue(venueType);
  const takeAdvance = eventBooking && usesBookingAdvance(venueType);
  if (eventVenue && childCount != null) {
    asWhole(childCount, 'Children', 0);
    if (Number(childCount) > 20) throw bad('Children must be a whole number from 0 to 20');
  }
  if (eventVenue && adultCount != null) asWhole(adultCount, 'Adults', 0);

  const startsAt = input.startsAt || input.starts_at;
  if (!startsAt) throw bad('starts_at is required');
  parseWall(startsAt);
  if (!walkIn && Date.parse(startsAt) < now.getTime()) {
    throw bad('Choose a date and time that have not passed');
  }
  if (!walkIn) assertWithinHours(resource.opening_hours, startsAt);

  const plannedEndsAt = addMinutes(startsAt, pkg.base_minutes);
  const slotMinutes = setup.slotMinutes;
  const bookingMode = resource.booking_mode === 'shared' ? 'shared' : 'exclusive';
  const exclusive = input.exclusive != null ? Boolean(input.exclusive) : pkg.book_whole === true;
  const bookWhole = pkg.book_whole === true || exclusive;
  const slotPeople = bookWhole && bookingMode === 'shared' ? capacity : people;
  const keys = lockKeys(
    { resource_id: resource.id, slot_minutes: slotMinutes, booking_mode: bookingMode },
    startsAt,
    plannedEndsAt
  );
  if (!keys.length) throw bad('The package does not cover a bookable time');
  await releaseClosedSlots(tenantId);
  await assertWindowCapacity(tenantId, resource, startsAt, plannedEndsAt, slotPeople, now, walkIn);

  let customer = await customerFromInput(tenantId, input);
  const hasWalkInCustomerDetails = walkIn && customer.customer_name && customer.customer_phone;
  if (wantsListedCustomer(input) || hasWalkInCustomerDetails) {
    customer = await listCustomerFromBooking(tenantId, customer, { walkIn, eventVenue });
  }
  const childName = textField(input.childName || input.child_name, 80);
  const agreedPrice = asMoney(
    input.agreedPrice ?? input.agreed_price ?? pkg.base_price ?? 0,
    'Total agreed price'
  );
  const advancePaid = takeAdvance
    ? asMoney(input.advancePaid ?? input.advance_paid ?? input.deposit ?? 0, 'Advance paid')
    : 0;
  if (advancePaid > agreedPrice && agreedPrice > 0) throw bad('The advance is more than the agreed price');
  const advanceMethod = takeAdvance ? (input.advanceMethod || input.advance_method || '') : '';
  if (advancePaid > 0 && advanceMethod && advanceMethod !== 'cash' && advanceMethod !== 'card') {
    throw bad('Choose cash or card for the advance');
  }
  if (takeAdvance && advancePaid > 0 && advanceMethod !== 'cash' && advanceMethod !== 'card') {
    throw bad('Choose cash or card for the advance');
  }

  const requestedStatus = String(input.status || '').toLowerCase();
  const confirm = requestedStatus === 'confirmed' || requestedStatus === 'reserved';
  const pending = requestedStatus === 'pending';
  const status = walkIn ? 'checked_in' : pending ? 'pending' : 'reserved';
  const share = takeAdvance ? advancePercentOf(pkg) : 0;
  if (eventBooking) {
    if (!customer.customer_name) throw bad(eventVenue ? 'Parent / customer is required' : 'Customer is required');
    if (!customer.customer_phone) throw bad('Phone is required');
    if (eventVenue && !childName) throw bad('Birthday child / event is required');
    if (takeAdvance && confirm && advancePaid < requiredAdvance(agreedPrice || pkg.base_price, share)) {
      throw bad(`The advance must be at least ${share}% of the package price`);
    }
  }

  if (!walkIn && eventVenue) {
    await assertEventGap(tenantId, resource.id, startsAt, plannedEndsAt);
  }

  const answers = readAnswers(pkg.questions, input.answers);
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const nowIso = now.toISOString();
  const data = {
    resource_id: String(resource.id),
    resource_name: resource.name,
    package_id: String(pkg.id),
    package_name: pkg.name,
    ...customer,
    child_name: childName || null,
    child_count: childCount != null && childCount !== '' ? Number(childCount) : null,
    adult_count: adultCount != null && adultCount !== '' ? Number(adultCount) : null,
    starts_at: startsAt,
    planned_ends_at: plannedEndsAt,
    service_date: parseWall(startsAt).date,
    people,
    slot_people: slotPeople,
    book_whole: bookWhole,
    exclusive,
    booking_mode: bookingMode,
    capacity,
    status,
    deposit: advancePaid,
    advance_paid: advancePaid,
    paid_amount: advancePaid,
    advance_method: advancePaid > 0 ? (advanceMethod || 'cash') : '',
    agreed_price: agreedPrice,
    advance_percent: share,
    event_booking: eventBooking,
    notes: input.notes ? String(input.notes).slice(0, 500) : null,
    answers,
    checked_in_at: walkIn ? startsAt : null,
    walk_in: walkIn,
    checked_out_at: null,
    extensions: [],
    suppressed_auto_blocks: 0,
    order_number: null,
    base_price: Number(pkg.base_price) || 0,
    base_minutes: pkg.base_minutes,
    extension_minutes: pkg.extension_minutes,
    extension_price: Number(pkg.extension_price) || 0,
    grace_minutes: pkg.grace_minutes,
    included_people: pkg.included_people,
    price_per_extra_person: Number(pkg.price_per_extra_person) || 0,
    slot_minutes: slotMinutes,
    tenant_id: String(tenantId),
    createdAt: nowIso,
    checkin_code: null,
    checkin_code_until: null,
  };
  let assigned = null;
  if (walkIn) {
    assigned = await assignCheckinCode(tenantId, id, now);
    data.checkin_code = assigned.checkin_code;
    data.checkin_code_until = assigned.checkin_code_until;
  }
  try {
    const created = await bookingRepository.createWithSlots(tenantId, id, data, keys);
    const booking = await decorateBooking(tenantId, created, now);
    if (!takeAdvance || advancePaid <= 0 || !user) return booking;
    try {
      const paymentReceipt = await recordBookingPayment(
        tenantId,
        user,
        created,
        advancePaid,
        advanceMethod || 'cash',
        `booking-advance-${id}`,
        'advance'
      );
      return { ...booking, payment_receipt: paymentReceipt };
    } catch (error) {
      await bookingRepository.deleteWithSlots(tenantId, created);
      throw error;
    }
  } catch (error) {
    if (assigned) await bookingRepository.releaseCheckinCode(tenantId, assigned.checkin_code, id);
    throw error;
  }
}

async function updateBooking(tenantId, id, input, now = new Date()) {
  const current = await requireOpen(tenantId, id);
  if (!WAITING_STATUSES.has(current.status)) throw bad('Only a pending or reserved booking can be edited');

  const setup = await loadSetup(tenantId);
  const pkg = activePackage(setup.packages, input.packageId || input.package_id || current.package_id);
  const linked = (pkg.resource_ids || []).map(String);
  const liveLinked = linked.find((resourceId) => setup.resources.some((item) => String(item.id) === resourceId));
  const resource = activeResource(
    setup.resources,
    input.resourceId || input.resource_id || current.resource_id || liveLinked
  );
  if (!packageSoldOnResource(pkg, resource.id, setup.resources)) {
    throw bad('This package is not sold on that zone');
  }

  const startsAt = input.startsAt || input.starts_at;
  if (!startsAt) throw bad('starts_at is required');
  parseWall(startsAt);
  if (Date.parse(startsAt) < now.getTime()) throw bad('Choose a date and time that have not passed');
  assertWithinHours(resource.opening_hours, startsAt);

  const childCount = input.childCount ?? input.child_count ?? current.child_count;
  const adultCount = input.adultCount ?? input.adult_count ?? current.adult_count;
  const countedPeople = childCount != null || adultCount != null
    ? (Number(childCount) || 0) + (Number(adultCount) || 0)
    : null;
  const people = asWhole(countedPeople ?? input.people ?? current.people ?? pkg.included_people ?? 1, 'people', 1);
  const capacity = Number(resource.capacity) || people;
  if (people > capacity) throw bad('This zone cannot take that many people');

  const plannedEndsAt = addMinutes(startsAt, pkg.base_minutes);
  const bookingMode = resource.booking_mode === 'shared' ? 'shared' : 'exclusive';
  const exclusive = input.exclusive != null ? Boolean(input.exclusive) : current.exclusive === true;
  const bookWhole = pkg.book_whole === true || exclusive;
  const slotPeople = bookWhole && bookingMode === 'shared' ? capacity : people;

  await releaseClosedSlots(tenantId);
  await assertWindowCapacity(
    tenantId,
    resource,
    startsAt,
    plannedEndsAt,
    slotPeople,
    now,
    false,
    current.id
  );

  const meta = current.event_booking || input.event_booking
    ? await getAuthRepository().getTenantMeta(tenantId)
    : null;
  const eventBooking = current.event_booking === true || input.event_booking === true;
  const eventVenue = eventBooking && isEventVenue(meta?.venue_type);
  const takeAdvance = eventBooking && usesBookingAdvance(meta?.venue_type);
  if (eventVenue && childCount != null) {
    asWhole(childCount, 'Children', 0);
    if (Number(childCount) > 20) throw bad('Children must be a whole number from 0 to 20');
  }
  if (eventVenue && adultCount != null) asWhole(adultCount, 'Adults', 0);

  const customer = await customerFromInput(tenantId, {
    ...input,
    customer_id: input.customer_id ?? current.customer_id,
    customer_name: input.customer_name ?? current.customer_name,
    customer_phone: input.customer_phone ?? current.customer_phone,
  });
  const childName = textField(input.childName ?? input.child_name ?? current.child_name, 80);
  if (eventBooking) {
    if (!customer.customer_name) throw bad(eventVenue ? 'Parent / customer is required' : 'Customer is required');
    if (!customer.customer_phone) throw bad('Phone is required');
    if (eventVenue && !childName) throw bad('Birthday child / event is required');
  }

  const agreedPrice = asMoney(
    input.agreedPrice ?? input.agreed_price ?? current.agreed_price ?? pkg.base_price ?? 0,
    'Total agreed price'
  );
  const paidAmount = asMoney(current.paid_amount ?? current.advance_paid ?? 0, 'Paid amount');
  if (paidAmount > agreedPrice) throw bad('The agreed price cannot be less than the amount already paid');
  const requestedStatus = String(input.status || current.status).toLowerCase();
  const status = requestedStatus === 'confirmed' || requestedStatus === 'reserved' ? 'reserved' : 'pending';
  const advancePercent = takeAdvance ? advancePercentOf(pkg) : 0;
  if (takeAdvance && status === 'reserved' && Number(current.advance_paid || 0) < requiredAdvance(agreedPrice || pkg.base_price, advancePercent)) {
    throw bad(`The advance must be at least ${advancePercent}% of the package price`);
  }
  if (eventBooking && eventVenue) await assertEventGap(tenantId, resource.id, startsAt, plannedEndsAt, current.id);

  const priorAnswers = Object.fromEntries((current.answers || []).map((answer) => [answer.id, answer.value]));
  const answers = readAnswers(pkg.questions, input.answers ?? priorAnswers);
  const nextBooking = {
    ...current,
    resource_id: String(resource.id),
    resource_name: resource.name,
    package_id: String(pkg.id),
    package_name: pkg.name,
    ...customer,
    child_name: childName || null,
    child_count: childCount != null && childCount !== '' ? Number(childCount) : null,
    adult_count: adultCount != null && adultCount !== '' ? Number(adultCount) : null,
    starts_at: startsAt,
    planned_ends_at: plannedEndsAt,
    service_date: parseWall(startsAt).date,
    people,
    slot_people: slotPeople,
    book_whole: bookWhole,
    exclusive,
    booking_mode: bookingMode,
    capacity,
    status,
    agreed_price: agreedPrice,
    advance_percent: advancePercent,
    notes: input.notes != null ? String(input.notes).slice(0, 500) : current.notes,
    answers,
    base_price: Number(pkg.base_price) || 0,
    base_minutes: pkg.base_minutes,
    extension_minutes: pkg.extension_minutes,
    extension_price: Number(pkg.extension_price) || 0,
    grace_minutes: pkg.grace_minutes,
    included_people: pkg.included_people,
    price_per_extra_person: Number(pkg.price_per_extra_person) || 0,
    slot_minutes: setup.slotMinutes,
    event_booking: eventBooking,
  };
  const keys = lockKeys(nextBooking, startsAt, plannedEndsAt);
  const updated = await bookingRepository.replaceSlots(tenantId, current, nextBooking, keys);
  return decorateBooking(tenantId, updated, now);
}

async function payBookingBalance(tenantId, user, id, input = {}, now = new Date()) {
  const booking = await requireOpen(tenantId, id);
  if (!WAITING_STATUSES.has(booking.status)) throw bad('Only a pending or reserved booking can be paid');
  const agreedPrice = asMoney(booking.agreed_price || 0, 'Total agreed price');
  const paidAmount = asMoney(booking.paid_amount ?? booking.advance_paid ?? 0, 'Paid amount');
  const balance = Math.round((agreedPrice - paidAmount) * 100) / 100;
  if (balance <= 0) throw bad('This booking has no remaining balance');
  const paymentMethod = String(input.paymentMethod || input.payment_method || 'cash').toLowerCase();
  if (!['cash', 'card'].includes(paymentMethod)) throw bad('Choose cash or card for the payment');

  const paidCents = Math.round(paidAmount * 100);
  const totalCents = Math.round(agreedPrice * 100);
  const keyId = String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(-60);
  const paymentReceipt = await recordBookingPayment(
    tenantId,
    user,
    booking,
    balance,
    paymentMethod,
    `booking-balance-${keyId}-${paidCents}-${totalCents}`,
    'balance payment'
  );
  const condition = 'attribute_exists(PK) AND (attribute_not_exists(paid_amount) OR paid_amount = :expected)';
  let updated;
  try {
    updated = await bookingRepository.replaceSlots(
      tenantId,
      booking,
      { paid_amount: agreedPrice },
      booking.slot_sks || [],
      condition,
      { ':expected': paidAmount }
    );
  } catch (error) {
    if (error.name === 'TransactionCanceledException') {
      throw bad('This booking balance changed. Refresh the reservation and try again.', 409);
    }
    throw error;
  }
  return {
    booking: await decorateBooking(tenantId, updated, now),
    payment_receipt: paymentReceipt,
    amount_paid: balance,
  };
}

async function payBookingAdvance(tenantId, user, id, input = {}, now = new Date()) {
  const booking = await requireOpen(tenantId, id);
  if (!WAITING_STATUSES.has(booking.status)) throw bad('Only a pending or reserved booking can be paid');
  const amount = asMoney(input.amount, 'Additional advance');
  if (amount <= 0) throw bad('Enter an additional advance payment');

  const agreedPrice = asMoney(booking.agreed_price || 0, 'Total agreed price');
  const paidAmount = asMoney(booking.paid_amount ?? booking.advance_paid ?? 0, 'Paid amount');
  const expectedPaidAmount = asMoney(input.expected_paid_amount, 'Expected paid amount');
  if (expectedPaidAmount !== paidAmount) {
    throw bad('This booking payment changed. Refresh the reservation and try again.', 409);
  }
  const paidCents = Math.round(paidAmount * 100);
  const amountCents = Math.round(amount * 100);
  const totalCents = Math.round(agreedPrice * 100);
  if (paidCents + amountCents > totalCents) {
    throw bad('The additional advance is more than the remaining balance');
  }

  const paymentMethod = String(input.payment_method || input.paymentMethod || 'cash').toLowerCase();
  if (!['cash', 'card'].includes(paymentMethod)) throw bad('Choose cash or card for the payment');
  const requestKey = String(input.idempotency_key || '').replace(/[^A-Za-z0-9_-]/g, '').slice(-48);
  if (!requestKey) throw bad('A payment request key is required');

  const keyId = String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(-48);
  const paymentReceipt = await recordBookingPayment(
    tenantId,
    user,
    booking,
    amount,
    paymentMethod,
    `booking-advance-edit-${keyId}-${requestKey}`,
    'additional advance'
  );
  const nextPaidAmount = (paidCents + amountCents) / 100;
  const nextAdvancePaid = (Math.round(Number(booking.advance_paid || 0) * 100) + amountCents) / 100;
  const condition = 'attribute_exists(PK) AND (attribute_not_exists(paid_amount) OR paid_amount = :paid) AND (attribute_not_exists(advance_paid) OR advance_paid = :advance)';
  let updated;
  try {
    updated = await bookingRepository.replaceSlots(
      tenantId,
      booking,
      { paid_amount: nextPaidAmount, advance_paid: nextAdvancePaid },
      booking.slot_sks || [],
      condition,
      { ':paid': paidAmount, ':advance': Number(booking.advance_paid || 0) }
    );
  } catch (error) {
    if (error.name === 'TransactionCanceledException') {
      throw bad('This booking payment changed. Refresh the reservation and try again.', 409);
    }
    throw error;
  }
  return {
    booking: await decorateBooking(tenantId, updated, now),
    payment_receipt: paymentReceipt,
    amount_paid: amount,
  };
}

async function requireOpen(tenantId, id) {
  const booking = await bookingRepository.getById(tenantId, id);
  if (!booking) throw bad('Booking not found', 404);
  return booking;
}

const CHECKIN_EARLY_MS = 30 * 60 * 1000;

async function checkIn(tenantId, id, input, now = new Date()) {
  const booking = await requireOpen(tenantId, id);
  if (!WAITING_STATUSES.has(booking.status)) throw bad('Only a reserved booking can be checked in');
  const bookedStart = Date.parse(booking.starts_at);
  if (Number.isFinite(bookedStart) && now.getTime() < bookedStart - CHECKIN_EARLY_MS) {
    throw bad('Check-in opens 30 minutes before the booking time');
  }
  const at = input?.startsAt || input?.starts_at;
  if (!at) throw bad('starts_at is required');
  parseWall(at);
  await releaseClosedSlots(tenantId);
  const plannedEndsAt = addMinutes(at, booking.base_minutes + manualCount(booking) * booking.extension_minutes);
  const keys = lockKeys(booking, at, plannedEndsAt);
  const assigned = booking.checkin_code
    ? { checkin_code: booking.checkin_code, checkin_code_until: booking.checkin_code_until }
    : await assignCheckinCode(tenantId, booking.id, now);
  try {
    const updated = await bookingRepository.replaceSlots(tenantId, booking, {
      status: 'checked_in',
      checked_in_at: at,
      starts_at: at,
      planned_ends_at: plannedEndsAt,
      service_date: parseWall(at).date,
      checkin_code: assigned.checkin_code,
      checkin_code_until: assigned.checkin_code_until,
    }, keys);
    return decorateBooking(tenantId, updated, now);
  } catch (error) {
    if (!booking.checkin_code) {
      await bookingRepository.releaseCheckinCode(tenantId, assigned.checkin_code, booking.id);
    }
    throw error;
  }
}

async function extendBooking(tenantId, id, now = new Date()) {
  let booking = await requireOpen(tenantId, id);
  if (booking.status !== 'checked_in') throw bad('Check the session in before extending it');
  booking = await syncAutoExtensions(tenantId, booking, now.toISOString());
  const offset = parseWall(booking.starts_at).offsetMinutes;
  const at = timestampAtOffset(now.getTime(), offset);
  const plannedEndsAt = addMinutes(booking.planned_ends_at, booking.extension_minutes);
  const from = booking.checked_in_at || booking.starts_at;
  const keys = lockKeys(booking, from, plannedEndsAt);
  const extension = {
    at,
    minutes: booking.extension_minutes,
    price: booking.extension_price,
    auto: false,
    slot_sks: keys,
  };
  const manuals = (booking.extensions || []).filter((entry) => !entry.auto);
  const updated = await bookingRepository.replaceSlots(tenantId, booking, {
    planned_ends_at: plannedEndsAt,
    extensions: [...manuals, extension],
  }, keys);
  return decorateBooking(tenantId, updated, now);
}

async function removeAutoExtension(tenantId, user, id, managerPin, now = new Date()) {
  const booking = await requireOpen(tenantId, id);
  if (booking.status !== 'checked_in') throw bad('Overtime can only be removed before checkout');
  const autos = (booking.extensions || []).filter((entry) => entry.auto);
  if (!autos.length) throw bad('There is no overtime block to remove');
  await verifyManagerPin(tenantId, user, managerPin);
  const removed = autos[autos.length - 1];
  const dropped = new Set(removed.slot_sks || []);
  const extensions = (booking.extensions || []).filter((entry) => entry !== removed);
  const slotSks = (booking.slot_sks || []).filter((sk) => !dropped.has(sk));
  const updated = await bookingRepository.replaceSlots(tenantId, booking, {
    extensions,
    suppressed_auto_blocks: (Number(booking.suppressed_auto_blocks) || 0) + 1,
  }, slotSks);
  return decorateBooking(tenantId, updated, now);
}

async function setStatus(tenantId, id, status, allowed, now = new Date()) {
  const booking = await requireOpen(tenantId, id);
  if (!allowed.includes(booking.status)) throw bad(`Cannot mark a ${booking.status} booking as ${status}`);
  const updated = await bookingRepository.replaceSlots(tenantId, booking, { status }, []);
  return decorateBooking(tenantId, updated, now);
}

async function saveAddOns(tenantId, id, input, now = new Date()) {
  const booking = await requireOpen(tenantId, id);
  if (booking.status !== 'checked_in') throw bad('Add-ons can only be saved on a checked-in session');

  const meta = await getAuthRepository().getTenantMeta(tenantId);
  const modules = resolveModules(meta || {});
  if (!modules.includes('inventory')) throw bad('Stock items are not enabled for this business', 403);

  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  const merged = rawLines.length ? mergeInstallmentLines(rawLines) : [];
  const addOns = [];
  for (const line of merged) {
    const item = await productRepository.getById(tenantId, line.itemId);
    if (!item) throw bad(`Item not found: ${line.itemId}`, 404);
    addOns.push({
      item_id: String(item.id),
      name: item.name,
      quantity: line.quantity,
      unit_price: Number(item.selling_price ?? item.price) || 0,
    });
  }

  const updated = await bookingRepository.update(tenantId, id, { add_ons: addOns });
  return decorateBooking(tenantId, updated, now);
}

async function cancelBooking(tenantId, id, options = {}, now = new Date()) {
  const input = options && typeof options === 'object' && !(options instanceof Date) ? options : {};
  const atNow = options instanceof Date ? options : now;
  let booking = await requireOpen(tenantId, id);

  if (booking.status === 'cancelled' && booking.order_number) {
    return {
      booking: await decorateBooking(tenantId, booking, atNow),
      order_number: booking.order_number,
      replayed: true,
    };
  }
  if (!['pending', 'reserved', 'checked_in'].includes(booking.status)) {
    throw bad(`Cannot mark a ${booking.status} booking as cancelled`);
  }

  if (booking.status === 'checked_in') {
    booking = await syncAutoExtensions(tenantId, booking, atNow.toISOString());
    const settings = await tenantSettingsService.getForTenant(tenantId);
    if (cancelChargeRequired(booking, settings.cancelGraceMinutes, atNow)) {
      return settleCancelledSession(tenantId, input.user, booking, input, atNow);
    }
  }

  const updated = await bookingRepository.replaceSlots(tenantId, booking, { status: 'cancelled' }, []);
  return decorateBooking(tenantId, updated, atNow);
}

async function settleCancelledSession(tenantId, user, booking, input, now) {
  if (!user) throw bad('Payment is required to cancel this session', 402, { code: 'CANCEL_PAYMENT_REQUIRED' });

  const requestedKey = String(input.idempotencyKey || input.idempotency_key || '').trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(requestedKey)) {
    const quote = chargeFor(booking, now.toISOString(), await loadPromotions(tenantId));
    throw bad('Payment is required to cancel this session', 402, {
      code: 'CANCEL_PAYMENT_REQUIRED',
      charge: quote.charge,
    });
  }

  const idempotencyKey = await bookingRepository.claimCheckout(tenantId, booking.id, requestedKey);
  const offset = parseWall(booking.starts_at).offsetMinutes;
  const at = input.checkedOutAt || input.checked_out_at || timestampAtOffset(now.getTime(), offset);
  parseWall(at);
  const quote = chargeFor(booking, at, await loadPromotions(tenantId));

  const meta = await getAuthRepository().getTenantMeta(tenantId);
  const modules = resolveModules(meta || {});
  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  if (rawLines.length && !modules.includes('inventory')) {
    throw bad('Stock items are not enabled for this business', 403);
  }
  const retailLines = rawLines.length ? mergeInstallmentLines(rawLines) : [];
  const sale = await getOrderRepository().processCashSale(tenantId, user, {
    lines: [
      {
        lineType: 'service',
        name: booking.package_name || 'Booking',
        unitPrice: quote.charge,
        quantity: 1,
        bookingId: booking.id,
        categoryName: 'Bookings',
      },
      ...retailLines,
    ],
    idempotencyKey,
    customerId: booking.customer_id,
    customerName: booking.customer_name,
    customerPhone: booking.customer_phone,
    shipping: input.shipping,
    shippingPercent: input.shippingPercent,
    discount: input.discount,
    discountPercent: input.discountPercent,
    discountReason: input.discountReason,
    managerPin: input.managerPin,
  });

  const cancelled = await bookingRepository.replaceSlots(tenantId, booking, {
    status: 'cancelled',
    checked_out_at: at,
    order_number: sale.order_number,
    extensions: booking.extensions || [],
  }, []);
  return {
    booking: await decorateBooking(tenantId, cancelled, now),
    order_number: sale.order_number,
    sale,
    replayed: Boolean(sale.replayed),
  };
}

async function checkout(tenantId, user, id, input, now = new Date()) {
  let booking = await requireOpen(tenantId, id);
  if (booking.status === 'completed' && booking.order_number) {
    return { booking: await decorateBooking(tenantId, booking, now), order_number: booking.order_number, replayed: true };
  }
  if (booking.status !== 'checked_in') throw bad('Check the session in before checkout');

  const requestedKey = String(input.idempotencyKey || input.idempotency_key || '').trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(requestedKey)) {
    throw bad('idempotencyKey is required (8-128 letters, digits, - or _)');
  }
  const idempotencyKey = await bookingRepository.claimCheckout(tenantId, id, requestedKey);
  booking = await syncAutoExtensions(tenantId, booking, now.toISOString());
  const offset = parseWall(booking.starts_at).offsetMinutes;
  const at = input.checkedOutAt || input.checked_out_at || timestampAtOffset(now.getTime(), offset);
  parseWall(at);
  const quote = chargeFor(booking, at, await loadPromotions(tenantId));

  const meta = await getAuthRepository().getTenantMeta(tenantId);
  const modules = resolveModules(meta || {});
  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  if (rawLines.length && !modules.includes('inventory')) {
    throw bad('Stock items are not enabled for this business', 403);
  }
  const retailLines = rawLines.length ? mergeInstallmentLines(rawLines) : [];
  const serviceLine = {
    lineType: 'service',
    name: booking.package_name || 'Booking',
    unitPrice: quote.charge,
    quantity: 1,
    bookingId: booking.id,
    categoryName: 'Bookings',
  };

  const sale = await getOrderRepository().processCashSale(tenantId, user, {
    lines: [serviceLine, ...retailLines],
    idempotencyKey,
    customerId: booking.customer_id,
    customerName: booking.customer_name,
    customerPhone: booking.customer_phone,
    shipping: input.shipping,
    shippingPercent: input.shippingPercent,
    discount: input.discount,
    discountPercent: input.discountPercent,
    discountReason: input.discountReason,
    managerPin: input.managerPin,
  });

  const completed = await bookingRepository.replaceSlots(tenantId, booking, {
    status: 'completed',
    checked_out_at: at,
    order_number: sale.order_number,
    extensions: booking.extensions || [],
  }, []);
  return {
    booking: await decorateBooking(tenantId, completed, now),
    order_number: sale.order_number,
    sale,
    replayed: Boolean(sale.replayed),
  };
}

module.exports = {
  OPEN_STATUSES,
  decorate,
  chargeFor,
  listBookings,
  getBooking,
  createBooking,
  updateBooking,
  payBookingBalance,
  payBookingAdvance,
  checkIn,
  releaseClosedSlots,
  extendBooking,
  saveAddOns,
  removeAutoExtension,
  cancelBooking,
  markNoShow: (tenantId, id, now) => setStatus(tenantId, id, 'no_show', ['pending', 'reserved'], now),
  checkout,
};
