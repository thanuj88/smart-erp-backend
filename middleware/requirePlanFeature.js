const { getAuthRepository } = require('../repositories/factory');
const { featuresForPlan } = require('../config/planFeatures');

/** Refuses the request unless the shop's subscription plan includes `feature`. */
function requirePlanFeature(feature) {
  return async (req, res, next) => {
    try {
      const tenantId = req.user?.tenantId;
      const subscription = tenantId ? await getAuthRepository().getSubscriptionForTenant(tenantId) : null;
      if (!featuresForPlan(subscription?.plan_code).includes(feature)) {
        return res.status(403).json({
          error: 'This feature is available on the Business plan and above',
          feature,
        });
      }
      return next();
    } catch (error) {
      console.error('requirePlanFeature error:', error);
      return res.status(503).json({ error: 'Authorization is temporarily unavailable' });
    }
  };
}

module.exports = requirePlanFeature;
