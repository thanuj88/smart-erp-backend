const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseExpenseInput,
  parseExpenseCategoryInput,
  sumExpenses,
  applyExpensesToSummary,
  parseExpenseDate,
} = require('../utils/expenses');

test('expense input accepts rent, electricity, and miscellaneous amounts', () => {
  const rent = parseExpenseInput({ category: 'Rent', amount: '1500.5', expense_date: '2026-12-01', note: ' Shop rent ' });
  assert.equal(rent.ok, true);
  assert.deepEqual(rent.value, {
    category: 'rent',
    amount: 1500.5,
    expense_date: '2026-12-01',
    note: 'Shop rent',
  });

  assert.equal(parseExpenseInput({ category: 'electricity', amount: 80 }).ok, true);
  assert.equal(parseExpenseInput({ category: 'miscellaneous', amount: 12.345 }).value.amount, 12.35);
});

test('admins can name a new expense category and expenses may use it', () => {
  const parsed = parseExpenseCategoryInput({ name: '  Water   bill ' });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, { id: 'water-bill', name: 'Water bill', built_in: false });
  assert.equal(parseExpenseCategoryInput({ name: '   ' }).ok, false);
  assert.equal(parseExpenseInput({ category: 'water-bill', amount: 25 }, new Date(), ['rent', 'water-bill']).ok, true);
});

test('expense input rejects unknown categories, zero amounts, and bad dates', () => {
  assert.equal(parseExpenseInput({ category: 'salary', amount: 10 }).ok, false);
  assert.equal(parseExpenseInput({ category: 'rent', amount: 0 }).ok, false);
  assert.equal(parseExpenseInput({ category: 'rent', amount: -5 }).ok, false);
  assert.equal(parseExpenseInput({ category: 'rent', amount: 10, expense_date: '2026-13-01' }).ok, false);
  assert.equal(parseExpenseDate('2026-02-30'), null);
});

test('period totals include only expenses whose local date matches the filter', () => {
  const expenses = [
    { amount: 100, expense_date: '2026-12-01' },
    { amount: 40, expense_date: '2026-12-23' },
    { amount: 15, expense_date: '2026-11-30' },
  ];
  const december = sumExpenses(expenses, (when) => {
    const date = new Date(when);
    return date.getFullYear() === 2026 && date.getMonth() === 11;
  });
  assert.equal(december, 140);
});

test('profit after expenses subtracts operating costs from cash-sales profit', () => {
  const next = applyExpensesToSummary(
    { total_revenue: 500, total_profit: 180, total_sales: 4 },
    50
  );
  assert.equal(next.gross_profit, 180);
  assert.equal(next.total_expenses, 50);
  assert.equal(next.total_profit, 130);
  assert.equal(next.total_revenue, 500);
});

test('profit can go negative when expenses exceed cash-sales profit', () => {
  const next = applyExpensesToSummary({ total_profit: 20 }, 75);
  assert.equal(next.total_profit, -55);
});
