const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withCustomerBirthdays } = require('../utils/customerBirthdays');

test('customer birthdays match phone formats and include check-in dates and birthday-party dates', () => {
  const customers = [{ id: 'customer-1', phone: '0771234567' }, { id: 'customer-2', phone: '0777654321' }];
  const bookings = [
    {
      customer_phone: '+94771234567',
      answers: [
        { label: "Child's birthday", value: '2020-05-12' },
        { label: 'Visit date', value: '2026-12-23' },
      ],
    },
    {
      customer_phone: '0771234567',
      event_booking: true,
      child_name: 'Ama',
      service_date: '2026-12-23',
      answers: [{ label: 'Birthday', value: '2026-12-23' }],
    },
  ];

  const result = withCustomerBirthdays(customers, bookings, 'LK');

  assert.deepEqual(result[0].birthdays, [
    { date: '2020-05-12', child_name: null },
    { date: '2026-12-23', child_name: 'Ama' },
  ]);
  assert.deepEqual(result[1].birthdays, []);
});

test('invalid dates and dates without a birthday label are not listed', () => {
  const customers = [{ id: 'customer-1', phone: '0771234567' }];
  const bookings = [{
    customer_phone: '0771234567',
    answers: [
      { label: 'Date of birth', value: '2020-02-30' },
      { label: 'Appointment date', value: '2020-02-20' },
    ],
  }];

  assert.deepEqual(withCustomerBirthdays(customers, bookings, 'LK')[0].birthdays, []);
});
