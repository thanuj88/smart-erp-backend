const bcrypt = require('bcryptjs');
const tenantSettingsService = require('./tenantSettingsService');
const orderService = require('./orderService');
const { previewReturn, approvePreview } = require('../utils/refundPolicy');

async function comparePin(pin, pinHash) {
  if (!pinHash) return false;
  return bcrypt.compare(String(pin), String(pinHash));
}

/**
 * Loaded lazily. Requiring the auth repository from a module the order
 * repository imports would cycle through the repository factory at startup.
 */
async function getUserWithCredentials(tenantId, userId) {
  const { getAuthRepository } = require('../repositories/factory');
  return getAuthRepository().findUserWithPassword(userId, tenantId);
}

/**
 * Server authority for a return. Throws status 400 or 404.
 * The current user's PIN is checked here and is never written onto the return.
 */
async function authorizeReturn({
  tenantId,
  user,
  orderNumber,
  lines,
  reason,
  returnType,
  userPin,
  salesReceiptId,
  warrantyMonths,
}) {
  const settings = await tenantSettingsService.getForTenant(tenantId);
  const order = await orderService.getOrderByNumber(tenantId, orderNumber);
  if (!order) {
    throw Object.assign(new Error('Order not found'), { status: 404 });
  }

  const draft = previewReturn({
    order,
    lines,
    reason,
    returnType,
    salesReceiptId,
    warrantyMonths,
    currencyCode: settings.currencyCode,
    refundWindowDays: settings.refundWindowDays,
    cashRefundApprovalThreshold: settings.cashRefundApprovalThreshold,
  });
  if (draft.needsPin) {
    const planAccessService = require('./planAccessService');
    const { FEATURES } = require('../config/features');
    await planAccessService.assertTenantHasFeature(tenantId, FEATURES.APPROVALS);
  }
  const pinUser = draft.needsPin ? await getUserWithCredentials(tenantId, user?.id) : null;
  return approvePreview(draft, {
    userPin,
    user: pinUser,
    comparePin,
  });
}

module.exports = { authorizeReturn };
