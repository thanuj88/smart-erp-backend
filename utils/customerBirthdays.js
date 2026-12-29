const { memberPhoneKey } = require('./phone');

const BIRTHDAY_LABEL = /birth|\bdob\b|b['’]?day/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(value) {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function addBirthday(index, phone, countryCode, date, childName = null) {
  const key = memberPhoneKey(phone, countryCode);
  const birthday = String(date || '').trim();
  if (!key || !isIsoDate(birthday)) return;

  const rows = index.get(key) || [];
  const name = String(childName || '').trim() || null;
  if (!rows.some((row) => row.date === birthday && row.child_name === name)) {
    rows.push({ date: birthday, child_name: name });
  }
  index.set(key, rows);
}

function buildCustomerBirthdayIndex(bookings, countryCode) {
  const index = new Map();
  for (const booking of Array.isArray(bookings) ? bookings : []) {
    if (booking.event_booking && booking.child_name) {
      const partyDate = booking.service_date || booking.starts_at?.slice(0, 10);
      addBirthday(index, booking.customer_phone, countryCode, partyDate, booking.child_name);
    }

    for (const answer of Array.isArray(booking.answers) ? booking.answers : []) {
      if (BIRTHDAY_LABEL.test(String(answer.label || ''))) {
        addBirthday(index, booking.customer_phone, countryCode, answer.value, booking.child_name);
      }
    }
  }

  for (const birthdays of index.values()) {
    birthdays.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        String(a.child_name || '').localeCompare(String(b.child_name || ''))
    );
  }
  return index;
}

function withCustomerBirthdays(customers, bookings, countryCode) {
  const index = buildCustomerBirthdayIndex(bookings, countryCode);
  return customers.map((customer) => ({
    ...customer,
    birthdays: index.get(memberPhoneKey(customer.phone, countryCode)) || [],
  }));
}

module.exports = { buildCustomerBirthdayIndex, withCustomerBirthdays };
