const express = require('express');
const router = express.Router();
const controller = require('../controllers/resourceController');
const { authenticate, requireInventoryManage } = require('../middleware/auth');
const requireModule = require('../middleware/requireModule');

router.use(authenticate);
router.use(requireModule('bookings', 'sessions'));

router.get('/', controller.list);
router.post('/', requireInventoryManage, controller.create);
router.put('/:id', requireInventoryManage, controller.update);
router.delete('/:id', requireInventoryManage, controller.remove);

module.exports = router;
