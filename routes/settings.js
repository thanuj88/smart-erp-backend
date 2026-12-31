const express = require('express');
const router = express.Router();
const settingsController = require('../controllers/settingsController');
const { authenticate, requireTenantAdminRole } = require('../middleware/auth');
const requirePermission = require('../middleware/requirePermission');
const { PERMISSIONS } = require('../config/permissions');

router.get('/', authenticate, settingsController.getSettings);

router.put(
  '/',
  authenticate,
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  settingsController.updateSettings
);

router.put(
  '/modules',
  authenticate,
  requirePermission(PERMISSIONS.SETTINGS_MANAGE),
  settingsController.updateModules
);

router.post(
  '/reset-business-data',
  authenticate,
  requireTenantAdminRole,
  settingsController.resetBusinessData
);

module.exports = router;
