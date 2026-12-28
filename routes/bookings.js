const express = require('express');
const router = express.Router();
const controller = require('../controllers/bookingController');
const { authenticate, requireTeller, requireCheckIn } = require('../middleware/auth');
const requireModule = require('../middleware/requireModule');
const requireFeature = require('../middleware/requireFeature');
const { FEATURES } = require('../config/features');

router.use(authenticate);
router.use(requireModule('bookings', 'sessions'));

router.get('/', controller.list);
router.post('/', requireCheckIn, controller.create);
router.get('/:id', controller.getOne);
router.put('/:id', requireCheckIn, controller.update);
router.post('/:id/pay-balance', requireTeller, controller.payBalance);
router.post('/:id/pay-advance', requireTeller, controller.payAdvance);
router.post('/:id/check-in', requireCheckIn, controller.checkIn);
router.post('/:id/add-ons', requireTeller, requireFeature(FEATURES.BOOKING_STOCK), controller.saveAddOns);
router.post('/:id/extend', requireTeller, controller.extend);
router.post('/:id/extensions/remove', requireTeller, controller.removeExtension);
router.post('/:id/checkout', requireTeller, controller.checkout);
router.post('/:id/cancel', requireTeller, controller.cancel);
router.post('/:id/no-show', requireTeller, controller.noShow);

module.exports = router;
