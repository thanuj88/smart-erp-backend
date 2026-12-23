/**
 * Slot locks use the shop's wall clock (the offset on the timestamp), so two staff
 * booking 14:00 local time take the same SLOT key even though the instant is UTC.
 * Intervals are half-open: a booking that ends at 15:00 does not hold the 15:00 slot.
 */

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function parseWall(iso) {
  const text = String(iso || '').trim();
  const match = text.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:Z|([+-])(\d{2}):?(\d{2}))$/
  );
  if (!match || Number.isNaN(Date.parse(text))) {
    throw badRequest('starts_at must be a date and time with a timezone');
  }
  const date = match[1];
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  const seconds = Number(match[4] || 0);
  let offsetMinutes = 0;
  if (match[5]) {
    const sign = match[5] === '-' ? -1 : 1;
    offsetMinutes = sign * (Number(match[6]) * 60 + Number(match[7]));
  }
  return {
    date,
    minutes,
    seconds,
    offsetMinutes,
    instant: Date.parse(text),
  };
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatOffset(offsetMinutes) {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function wallFromInstant(instant, offsetMinutes) {
  const local = new Date(instant + offsetMinutes * 60 * 1000);
  const date = `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return {
    date,
    minutes,
    hhmm: `${pad(local.getUTCHours())}${pad(local.getUTCMinutes())}`,
    label: `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`,
  };
}

function addMinutes(iso, minutes) {
  const wall = parseWall(iso);
  const instant = wall.instant + Number(minutes) * 60 * 1000;
  const shifted = wallFromInstant(instant, wall.offsetMinutes);
  const seconds = pad(wall.seconds || 0);
  return `${shifted.date}T${shifted.label}:${seconds}${formatOffset(wall.offsetMinutes)}`;
}

function timestampAtOffset(instant, offsetMinutes) {
  const shifted = wallFromInstant(instant, offsetMinutes);
  return `${shifted.date}T${shifted.label}:00${formatOffset(offsetMinutes)}`;
}

function weekdayKey(dateStr) {
  const [year, month, day] = String(dateStr).split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

function slotKeys(resourceId, startsAt, endsAt, slotMinutes) {
  const start = parseWall(startsAt);
  const end = parseWall(endsAt);
  const step = Math.max(1, Math.floor(Number(slotMinutes) || 30));
  if (!(end.instant > start.instant)) return [];

  const snappedMinutes = Math.floor(start.minutes / step) * step;
  let cursor = start.instant - (start.minutes - snappedMinutes) * 60 * 1000;
  const keys = [];
  for (let guard = 0; cursor < end.instant && guard < 500; guard += 1) {
    const slotEnd = cursor + step * 60 * 1000;
    if (slotEnd > start.instant && cursor < end.instant) {
      const wall = wallFromInstant(cursor, start.offsetMinutes);
      keys.push({
        sk: `SLOT#${resourceId}#${wall.date}#${wall.hhmm}`,
        date: wall.date,
        hhmm: wall.hhmm,
      });
    }
    cursor = slotEnd;
  }
  return keys;
}

function defaultOpeningHours() {
  return Object.fromEntries(
    ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, { open: '09:00', close: '21:00' }])
  );
}

function normalizeOpeningHours(value) {
  if (value == null) return defaultOpeningHours();
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('opening_hours must describe each weekday');
  }
  const hours = {};
  for (const day of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    const row = value[day];
    if (row == null || row.closed === true) {
      hours[day] = null;
      continue;
    }
    const open = String(row.open || '');
    const close = String(row.close || '');
    if (!TIME_PATTERN.test(open) || !TIME_PATTERN.test(close) || open >= close) {
      throw badRequest(`${day} needs an opening time before the closing time`);
    }
    hours[day] = { open, close };
  }
  return hours;
}

function assertWithinHours(openingHours, startsAt) {
  const wall = parseWall(startsAt);
  const day = weekdayKey(wall.date);
  const row = openingHours?.[day];
  if (!row) {
    throw badRequest('This resource is closed then');
  }
  const label = wallFromInstant(wall.instant, wall.offsetMinutes).label;
  if (label < row.open || label >= row.close) {
    throw badRequest(`Bookings start between ${row.open} and ${row.close}`);
  }
}

function gridMinutes(packages) {
  const values = (packages || [])
    .map((pkg) => Math.floor(Number(pkg.extension_minutes)))
    .filter((minutes) => minutes > 0);
  if (!values.length) return 30;
  return Math.min(...values);
}

module.exports = {
  WEEKDAYS,
  badRequest,
  parseWall,
  addMinutes,
  timestampAtOffset,
  weekdayKey,
  slotKeys,
  defaultOpeningHours,
  normalizeOpeningHours,
  assertWithinHours,
  gridMinutes,
  wallFromInstant,
};
