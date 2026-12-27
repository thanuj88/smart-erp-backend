const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const requireModule = require('../middleware/requireModule');
const requirePlanFeature = require('../middleware/requirePlanFeature');
const { FEATURES } = require('../config/planFeatures');
const { getDataset } = require('../services/exportService');
const { downloadExport } = require('../controllers/exportController');

router.use(authenticate);

// Role first, so someone who may never export is not told to buy an upgrade.
function requireDatasetAccess(req, res, next) {
  const dataset = getDataset(req.params.type);
  if (!dataset) return res.status(404).json({ error: 'Unknown export type' });
  if (!dataset.canAccess(req.user)) {
    return res.status(403).json({ error: 'Access denied. Insufficient permissions.' });
  }
  return next();
}

function requireDatasetModule(req, res, next) {
  const { module } = getDataset(req.params.type);
  return module ? requireModule(module)(req, res, next) : next();
}

// GET /api/exports/:type?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=Area/City
router.get(
  '/:type',
  requireDatasetAccess,
  requirePlanFeature(FEATURES.EXPORT),
  requireDatasetModule,
  downloadExport
);

module.exports = router;
