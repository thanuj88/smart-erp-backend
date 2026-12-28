const express = require('express');
const router = express.Router();
const expenseController = require('../controllers/expenseController');
const { authenticate, requireAdmin, requireExpenseAccess, requireExpenseWrite } = require('../middleware/auth');
const requireFeature = require('../middleware/requireFeature');
const { FEATURES } = require('../config/features');

router.use(authenticate);
router.use(requireExpenseAccess);
router.use(requireFeature(FEATURES.EXPENSES));

router.get('/categories', expenseController.getExpenseCategories);
router.post('/categories', requireAdmin, expenseController.createExpenseCategory);
router.get('/', expenseController.getExpenses);
router.post('/', requireExpenseWrite, expenseController.createExpense);
router.put('/:id', requireExpenseWrite, expenseController.updateExpense);
router.delete('/:id', requireExpenseWrite, expenseController.deleteExpense);

module.exports = router;
