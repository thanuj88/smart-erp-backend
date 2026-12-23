const { getAuthRepository } = require('../repositories/factory');
const { resolveModules } = require('../config/businessTypes');

/**
 * Hiding a menu entry is not access control. Pass every module that grants the route;
 * the shop needs one of them. A missing tenant record is treated as retail.
 */
function requireModule(...modules) {
  const needed = modules.flat();
  return async (req, res, next) => {
    try {
      const tenantId = req.user?.tenantId ?? req.user?.tenant_id;
      if (tenantId == null || tenantId === '') return next();

      const meta = await getAuthRepository().getTenantMeta(tenantId);
      const resolved = resolveModules(meta || {});
      req.modules = resolved;
      req.businessType = meta?.business_type || 'retail';
      if (!needed.some((key) => resolved.includes(key))) {
        return res.status(403).json({
          error: 'This feature is not available for this business',
          module: needed[0],
        });
      }
      return next();
    } catch (error) {
      console.error('requireModule error:', error);
      return res.status(503).json({ error: 'Authorization is temporarily unavailable' });
    }
  };
}

module.exports = requireModule;
