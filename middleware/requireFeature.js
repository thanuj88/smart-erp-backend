const planAccessService = require('../services/planAccessService');

/**
 * Refuses the request unless the shop's SaaS plan includes `feature`.
 * Tenant comes from the JWT. A plan with no features list allows every key.
 */
function requireFeature(feature) {
  return async (req, res, next) => {
    try {
      const tenantId = req.user?.tenantId ?? req.user?.tenant_id;
      if (tenantId == null || tenantId === '' || String(tenantId) === '0') return next();

      const allowed = await planAccessService.tenantHasFeature(tenantId, feature);
      if (!allowed) {
        return res.status(403).json({
          error: 'This feature is not included in your plan',
          feature,
        });
      }
      return next();
    } catch (error) {
      console.error('requireFeature error:', error);
      return res.status(503).json({ error: 'Authorization is temporarily unavailable' });
    }
  };
}

module.exports = requireFeature;
