const { canSeeCost, canSeeProfit, redactMoneyFields } = require('../utils/costVisibility');

/**
 * Strips cost and profit fields from every JSON response unless the caller may see them.
 * Mount after `authenticate` on routers that return products or sales, so a new endpoint
 * or field cannot leak margin to tellers by accident.
 */
async function redactCost(req, res, next) {
  try {
    let profit = canSeeProfit(req.user);
    const tenantId = req.user?.tenantId ?? req.user?.tenant_id;
    if (profit && tenantId != null && tenantId !== '' && String(tenantId) !== '0') {
      const planAccessService = require('../services/planAccessService');
      const { FEATURES } = require('../config/features');
      profit = await planAccessService.tenantHasFeature(tenantId, FEATURES.PROFIT_REPORTS);
    }
    const allowed = { cost: canSeeCost(req.user), profit };
    if (allowed.cost && allowed.profit) return next();

    const originalJson = res.json.bind(res);
    res.json = (body) => originalJson(redactMoneyFields(body, allowed));
    next();
  } catch (error) {
    console.error('redactCost error:', error);
    return res.status(503).json({ error: 'Authorization is temporarily unavailable' });
  }
}

module.exports = redactCost;
