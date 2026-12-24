const expenseService = require('../services/expenseService');
const { resolveTenantId } = require('../utils/tenant');
const { parseExpenseInput, parseExpenseCategoryInput } = require('../utils/expenses');
const { isAdminUser } = require('../middleware/auth');
const activityLog = require('../services/activityLogService');

function recorderName(user) {
  return user?.full_name || user?.fullName || user?.name || user?.username || user?.email || null;
}

function canEditExpense(user, expense) {
  if (isAdminUser(user)) return true;
  return expense && String(expense.recorded_by) === String(user?.id);
}

async function allowedCategoryIds(tenantId) {
  const categories = await expenseService.getCategories(tenantId);
  return categories.map((row) => row.id);
}

exports.getExpenseCategories = async (req, res) => {
  try {
    const categories = await expenseService.getCategories(resolveTenantId(req));
    res.json(categories);
  } catch (error) {
    console.error('Error fetching expense categories:', error);
    res.status(500).json({ error: 'Failed to fetch expense categories' });
  }
};

exports.createExpenseCategory = async (req, res) => {
  try {
    const parsed = parseExpenseCategoryInput(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const result = await expenseService.createCategory(resolveTenantId(req), parsed.value);
    if (result.conflict) {
      return res.status(400).json({ error: 'That expense category already exists' });
    }
    res.status(201).json(result.category);
  } catch (error) {
    console.error('Error creating expense category:', error);
    res.status(500).json({ error: 'Failed to create expense category' });
  }
};

exports.getExpenses = async (req, res) => {
  try {
    const expenses = await expenseService.getAll(resolveTenantId(req));
    res.json(expenses);
  } catch (error) {
    console.error('Error fetching expenses:', error);
    res.status(500).json({ error: 'Failed to fetch expenses' });
  }
};

exports.createExpense = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const parsed = parseExpenseInput(req.body, new Date(), await allowedCategoryIds(tenantId));
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const expense = await expenseService.create(tenantId, {
      ...parsed.value,
      recorded_by: req.user?.id != null ? String(req.user.id) : null,
      recorded_by_name: recorderName(req.user),
    });

    await activityLog.record(req, {
      action: activityLog.ACTIONS.EXPENSE_CREATED,
      targetId: expense.id,
      targetLabel: `${expense.category} ${expense.amount}`,
      detail: expense.expense_date,
    });

    res.status(201).json(expense);
  } catch (error) {
    console.error('Error creating expense:', error);
    res.status(500).json({ error: 'Failed to create expense' });
  }
};

exports.updateExpense = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const existing = await expenseService.getById(tenantId, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Expense not found' });
    if (!canEditExpense(req.user, existing)) {
      return res.status(403).json({ error: 'You can only change expenses you recorded' });
    }

    const parsed = parseExpenseInput(
      {
        category: req.body.category ?? existing.category,
        amount: req.body.amount ?? existing.amount,
        expense_date: req.body.expense_date ?? req.body.expenseDate ?? existing.expense_date,
        note: req.body.note !== undefined ? req.body.note : existing.note,
      },
      new Date(),
      await allowedCategoryIds(tenantId)
    );
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const expense = await expenseService.update(tenantId, req.params.id, parsed.value);
    await activityLog.record(req, {
      action: activityLog.ACTIONS.EXPENSE_UPDATED,
      targetId: expense.id,
      targetLabel: `${expense.category} ${expense.amount}`,
      detail: expense.expense_date,
    });
    res.json(expense);
  } catch (error) {
    console.error('Error updating expense:', error);
    res.status(500).json({ error: 'Failed to update expense' });
  }
};

exports.deleteExpense = async (req, res) => {
  try {
    const tenantId = resolveTenantId(req);
    const existing = await expenseService.getById(tenantId, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Expense not found' });
    if (!canEditExpense(req.user, existing)) {
      return res.status(403).json({ error: 'You can only delete expenses you recorded' });
    }

    await expenseService.delete(tenantId, req.params.id);
    await activityLog.record(req, {
      action: activityLog.ACTIONS.EXPENSE_DELETED,
      targetId: existing.id,
      targetLabel: `${existing.category} ${existing.amount}`,
      detail: existing.expense_date,
    });
    res.json({ message: 'Expense deleted' });
  } catch (error) {
    console.error('Error deleting expense:', error);
    res.status(500).json({ error: 'Failed to delete expense' });
  }
};
