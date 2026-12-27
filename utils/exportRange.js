/**
 * Date range and time zone handling for exports. `from` and `to` are calendar days (inclusive)
 * in the caller's time zone, so a late-evening sale lands on the day the shop saw it.
 */
const { parseCalendarDay } = require('./tellerSales');

const MAX_RANGE_DAYS = 366;
const MS_DAY = 24 * 60 * 60 * 1000;

const fail = (message) => Object.assign(new Error(message), { status: 400 });

const isBlank = (value) => value == null || String(value).trim() === '';

function dayNumber(day) {
  const [year, month, date] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date) / MS_DAY;
}

/** Returns `{ from, to }`, or null when both are empty and the range is optional. */
function parseExportRange(query = {}, { required = true } = {}) {
  const { from, to } = query;
  if (isBlank(from) && isBlank(to) && !required) return null;
  if (isBlank(from) || isBlank(to)) throw fail('Choose both a from date and a to date');

  const start = String(from).trim();
  const end = String(to).trim();
  if (!parseCalendarDay(start) || !parseCalendarDay(end)) throw fail('Dates must be YYYY-MM-DD');

  const days = dayNumber(end) - dayNumber(start) + 1;
  if (days < 1) throw fail('From date must be on or before the to date');
  if (days > MAX_RANGE_DAYS) throw fail(`Choose a date range of ${MAX_RANGE_DAYS} days or less`);
  return { from: start, to: end };
}

/** `clock.dateTime(value)` and `clock.day(value)` render a timestamp in the given IANA zone. */
function zoneClock(timeZone = 'UTC') {
  let format;
  try {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: String(timeZone || 'UTC'),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    throw fail('Unknown time zone');
  }

  const dateTime = (value) => {
    const date = new Date(value ?? NaN);
    if (Number.isNaN(date.getTime())) return '';
    const part = Object.fromEntries(format.formatToParts(date).map((p) => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
  };

  return { dateTime, day: (value) => dateTime(value).slice(0, 10) };
}

const inRange = (day, range) => !range || (Boolean(day) && day >= range.from && day <= range.to);

module.exports = { MAX_RANGE_DAYS, parseExportRange, zoneClock, inRange };
