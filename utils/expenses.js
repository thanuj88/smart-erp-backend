/**
 * Shop operating expenses (rent, electricity, miscellaneous).
 * Profit after expenses is cash-sales profit minus these amounts.
 */

const { roundMoney } = require('./salePricing');

const EXPENSE_CATEGORIES = ['rent', 'electricity', 'miscellaneous'];
const DEFAULT_EXPENSE_CATEGORIES = [
  { id: 'rent', name: 'Rent', built_in: true },
  { id: 'electricity', name: 'Electricity', built_in: true },
  { id: 'miscellaneous', name: 'Miscellaneous', built_in: true },
];
const NOTE_MAX = 200;
const CATEGORY_NAME_MAX = 40;

function normalizeCategoryId(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseExpenseCategoryInput(body = {}) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'Category name is required' };
  if (name.length > CATEGORY_NAME_MAX) {
    return { ok: false, error: `Category name must be ${CATEGORY_NAME_MAX} characters or less` };
  }
  const id = normalizeCategoryId(name);
  if (!id) return { ok: false, error: 'Category name must include letters or numbers' };
  return { ok: true, value: { id, name, built_in: false } };
}

function todayLocalDate(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseExpenseDate(value, now = new Date()) {
  if (value == null || value === '') return todayLocalDate(now);
  const text = String(value).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return text;
}

function expenseLocalNoonIso(expenseDate) {
  const parsed = parseExpenseDate(expenseDate);
  if (!parsed) return null;
  const [year, month, day] = parsed.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0).toISOString();
}

function parseExpenseInput(body = {}, now = new Date(), allowedCategories = EXPENSE_CATEGORIES) {
  const category = normalizeCategoryId(body.category);
  const allowed = (allowedCategories || EXPENSE_CATEGORIES).map((item) =>
    typeof item === 'string' ? item : item.id
  );
  if (!allowed.includes(category)) {
    return { ok: false, error: 'Choose an expense category from the list' };
  }

  const amount = roundMoney(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Amount must be greater than zero' };
  }

  const expenseDate = parseExpenseDate(body.expense_date ?? body.expenseDate, now);
  if (!expenseDate) {
    return { ok: false, error: 'Expense date must be a valid calendar date' };
  }

  const noteRaw = body.note == null ? '' : String(body.note).trim();
  if (noteRaw.length > NOTE_MAX) {
    return { ok: false, error: `Note must be ${NOTE_MAX} characters or less` };
  }

  return {
    ok: true,
    value: {
      category,
      amount,
      expense_date: expenseDate,
      note: noteRaw || null,
    },
  };
}

function sumExpenses(expenses, dateFilter) {
  return roundMoney(
    (expenses || []).reduce((sum, expense) => {
      const when = expenseLocalNoonIso(expense.expense_date) || expense.created_at;
      if (typeof dateFilter === 'function' && !dateFilter(when)) return sum;
      return sum + (Number(expense.amount) || 0);
    }, 0)
  );
}

function applyExpensesToSummary(summary, expensesTotal) {
  const expenses = roundMoney(expensesTotal);
  const grossProfit = roundMoney(summary?.total_profit || 0);
  return {
    ...summary,
    total_expenses: expenses,
    gross_profit: grossProfit,
    total_profit: roundMoney(grossProfit - expenses),
  };
}

module.exports = {
  EXPENSE_CATEGORIES,
  DEFAULT_EXPENSE_CATEGORIES,
  NOTE_MAX,
  CATEGORY_NAME_MAX,
  normalizeCategoryId,
  parseExpenseCategoryInput,
  todayLocalDate,
  parseExpenseDate,
  expenseLocalNoonIso,
  parseExpenseInput,
  sumExpenses,
  applyExpensesToSummary,
};
