const tenantSettingsService = require('../services/tenantSettingsService');
const {
  getPlatformRepository,
  getTenantDataResetRepository,
} = require('../repositories/factory');
const { ROLES } = require('../config/permissions');

function tenantIdFromUser(user) {
  if (!user) return null;
  const id = user.tenantId ?? user.tenant_id;
  if (id == null || id === '') return null;
  return String(id);
}

const getSettings = async (req, res) => {
  try {
    const tenantId = tenantIdFromUser(req.user);
    if (!tenantId && req.user?.role !== ROLES.SUPER_ADMIN) {
      return res.status(400).json({ error: 'No store associated with this account' });
    }
    if (!tenantId) {
      return res.json(tenantSettingsService.getForTenant(null));
    }
    const settings = await tenantSettingsService.getForTenant(tenantId);
    res.json(settings);
  } catch (error) {
    console.error('Get settings error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const updateSettings = async (req, res) => {
  try {
    const tenantId = tenantIdFromUser(req.user);
    if (!tenantId) {
      return res.status(400).json({ error: 'No store associated with this account' });
    }

    const settings = await tenantSettingsService.updateForTenant(tenantId, {
      businessName: req.body.businessName,
      currencyCode: req.body.currencyCode,
      currencyLabel: req.body.currency,
      currencySymbol: req.body.currencySymbol,
      countryCode: req.body.countryCode,
      taxRate: req.body.taxRate,
      taxMode: req.body.taxMode,
      lowStockThreshold: req.body.lowStockThreshold,
      receiptFooter: req.body.receiptFooter,
      receipt: req.body.receipt,
      removeReceiptLogo: req.body.removeReceiptLogo,
      dashboardWidgets: req.body.dashboardWidgets,
      discountLimits: req.body.discountLimits,
      refundWindowDays: req.body.refundWindowDays,
      cashRefundApprovalThreshold: req.body.cashRefundApprovalThreshold,
      cancelGraceMinutes: req.body.cancelGraceMinutes,
    });

    res.json(settings);
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(error.status || 500).json({ error: error.message || 'Server error' });
  }
};

const updateModules = async (req, res) => {
  try {
    const tenantId = tenantIdFromUser(req.user);
    if (!tenantId) {
      return res.status(400).json({ error: 'No store associated with this account' });
    }
    const tenant = await getPlatformRepository().setEnabledModules(tenantId, req.body.enabledModules);
    res.json({
      businessType: tenant.business_type,
      enabledModules: tenant.enabled_modules,
      modules: tenant.modules,
    });
  } catch (error) {
    console.error('Update modules error:', error);
    res.status(error.status || 500).json({ error: error.message || 'Server error' });
  }
};

const resetBusinessData = async (req, res) => {
  const tenantId = tenantIdFromUser(req.user);
  if (!tenantId || /^0+$/.test(tenantId)) {
    return res.status(400).json({ error: 'No store associated with this account' });
  }
  if (req.body?.confirmation !== 'RESET') {
    return res.status(400).json({ error: 'Type RESET to confirm this action' });
  }

  try {
    const deletedCount = await getTenantDataResetRepository().deleteBusinessData(tenantId);
    res.json({ message: 'Business data reset complete', deletedCount });
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('Reset business data error:', error);
    res.status(status).json({ error: status >= 500 ? 'Server error' : error.message });
  }
};

module.exports = { getSettings, updateSettings, updateModules, resetBusinessData };
