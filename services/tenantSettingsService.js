const { GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { getDynamoClient } = require('../config/dynamodb');
const databaseConfig = require('../config/dataStore');
const { tenantPk } = require('../utils/tenant');
const authDynamo = require('../repositories/dynamodb/authDynamoRepository');
const {
  CURRENCIES,
  DEFAULT_CURRENCY_CODE,
  getCurrencyByCode,
  parseCurrencyLabel,
} = require('../config/currency');
const { DEFAULT_COUNTRY_CODE, getCountry } = require('../utils/phone');
const { DEFAULT_RECEIPT, normalizeReceipt, mergeReceipt, saveReceiptLogo } = require('../config/receipt');
const { normalizeDiscountLimits } = require('../utils/discountPolicy');
const {
  normalizeRefundWindowDays,
  normalizeCashRefundApprovalThreshold,
} = require('../utils/refundPolicy');
const { normalizeCancelGraceMinutes } = require('../utils/cancelGrace');
const { normalizeTaxMode } = require('../utils/salePricing');

const SETTINGS_SK = 'SETTINGS';

const DEFAULT_DASHBOARD_WIDGETS = {
  cashRevenue: true,
  installmentIn: true,
  actualIncome: true,
  cashProfit: true,
  salesChart: true,
  categoryMix: true,
  overduePlans: true,
  lowStockBanner: true,
  outOfStock: true,
  deadStock: true,
  lowStock: true,
  topProducts: true,
};

const DEFAULTS = {
  businessName: '',
  currencyCode: DEFAULT_CURRENCY_CODE,
  currencySymbol: getCurrencyByCode(DEFAULT_CURRENCY_CODE).symbol,
  countryCode: DEFAULT_COUNTRY_CODE,
  taxRate: 0,
  taxMode: 'none',
  lowStockThreshold: 15,
  receiptFooter: DEFAULT_RECEIPT.footer,
  dashboardWidgets: { ...DEFAULT_DASHBOARD_WIDGETS },
};

function normalizeDashboardWidgets(raw) {
  const next = { ...DEFAULT_DASHBOARD_WIDGETS };
  if (!raw || typeof raw !== 'object') return next;
  Object.keys(DEFAULT_DASHBOARD_WIDGETS).forEach((key) => {
    if (raw[key] === false) next[key] = false;
    if (raw[key] === true) next[key] = true;
  });
  return next;
}

function normalizeSettings(item, tenantMeta) {
  const code = item?.currency_code || item?.currencyCode || DEFAULT_CURRENCY_CODE;
  const preset = getCurrencyByCode(code);
  const symbol =
    item?.currency_symbol || item?.currencySymbol || preset.symbol;
  const country = getCountry(
    item?.country_code || item?.countryCode || tenantMeta?.country_code || DEFAULTS.countryCode
  );
  const receipt = normalizeReceipt(
    item?.receipt,
    item?.receipt_footer || item?.receiptFooter || DEFAULTS.receiptFooter
  );

  return {
    businessName: item?.business_name || item?.businessName || tenantMeta?.name || '',
    currencyCode: preset.code,
    currencySymbol: symbol,
    currencyLabel: preset.label,
    countryCode: country.code,
    countryName: country.name,
    countryDialCode: country.dialCode,
    taxRate: (() => {
      const n = Number(item?.tax_rate ?? item?.taxRate ?? DEFAULTS.taxRate);
      if (!Number.isFinite(n) || n < 0) return 0;
      return Math.min(n, 100);
    })(),
    taxMode: normalizeTaxMode(item?.tax_mode ?? item?.taxMode ?? DEFAULTS.taxMode),
    lowStockThreshold: Number(
      item?.low_stock_threshold ?? item?.lowStockThreshold ?? DEFAULTS.lowStockThreshold
    ),
    receipt,
    receiptFooter: receipt.footer,
    dashboardWidgets: normalizeDashboardWidgets(item?.dashboard_widgets || item?.dashboardWidgets),
    discountLimits: normalizeDiscountLimits(item?.discount_limits || item?.discountLimits),
    refundWindowDays: normalizeRefundWindowDays(item?.refund_window_days ?? item?.refundWindowDays),
    cashRefundApprovalThreshold: normalizeCashRefundApprovalThreshold(
      item?.cash_refund_approval_threshold ?? item?.cashRefundApprovalThreshold
    ),
    cancelGraceMinutes: normalizeCancelGraceMinutes(
      item?.cancel_grace_minutes ?? item?.cancelGraceMinutes
    ),
    currency: { code: preset.code, symbol },
  };
}

async function getForTenant(tenantId) {
  if (tenantId == null || tenantId === '') {
    return { ...normalizeSettings(null, null), currency: getCurrencyByCode(DEFAULT_CURRENCY_CODE) };
  }

  const client = getDynamoClient();
  const tenantMeta = await authDynamo.getTenantMeta(tenantId);

  const res = await client.send(
    new GetCommand({
      TableName: databaseConfig.dynamodb.tableName,
      Key: { PK: tenantPk(tenantId), SK: SETTINGS_SK },
    })
  );

  return normalizeSettings(res.Item, tenantMeta);
}

async function updateForTenant(tenantId, payload) {
  if (tenantId == null || tenantId === '') {
    throw Object.assign(new Error('Tenant is required'), { status: 400 });
  }

  const current = await getForTenant(tenantId);
  let currencyCode = current.currencyCode;
  let currencySymbol = current.currencySymbol;

  if (payload.currencyCode) {
    currencyCode = getCurrencyByCode(payload.currencyCode).code;
    currencySymbol = getCurrencyByCode(currencyCode).symbol;
  } else if (payload.currencyLabel) {
    const parsed = parseCurrencyLabel(payload.currencyLabel);
    if (parsed) {
      currencyCode = parsed.code;
      currencySymbol = parsed.symbol;
    }
  }

  if (payload.currencySymbol != null && String(payload.currencySymbol).trim()) {
    currencySymbol = String(payload.currencySymbol).trim();
  }

  let countryCode = current.countryCode;
  if (payload.countryCode != null && String(payload.countryCode).trim()) {
    countryCode = getCountry(String(payload.countryCode).trim()).code;
  }

  const taxRate = payload.taxRate != null ? Number(payload.taxRate) : current.taxRate;
  const taxMode = payload.taxMode != null ? normalizeTaxMode(payload.taxMode) : current.taxMode;
  const lowStockThreshold =
    payload.lowStockThreshold != null
      ? Number(payload.lowStockThreshold)
      : current.lowStockThreshold;

  const dashboardWidgets =
    payload.dashboardWidgets != null
      ? normalizeDashboardWidgets(payload.dashboardWidgets)
      : current.dashboardWidgets;

  const discountLimits = payload.discountLimits != null
    ? normalizeDiscountLimits(payload.discountLimits, current.discountLimits)
    : normalizeDiscountLimits(current.discountLimits);

  const refundWindowDays = payload.refundWindowDays != null
    ? normalizeRefundWindowDays(payload.refundWindowDays)
    : current.refundWindowDays;
  const cashRefundApprovalThreshold = payload.cashRefundApprovalThreshold != null
    ? normalizeCashRefundApprovalThreshold(payload.cashRefundApprovalThreshold)
    : current.cashRefundApprovalThreshold;
  const cancelGraceMinutes = payload.cancelGraceMinutes != null
    ? normalizeCancelGraceMinutes(payload.cancelGraceMinutes)
    : current.cancelGraceMinutes;

  const receipt = mergeReceipt(current.receipt || DEFAULT_RECEIPT, payload);
  if (payload.removeReceiptLogo) {
    receipt.logo = null;
  } else if (payload.receipt?.logo && String(payload.receipt.logo).startsWith('data:')) {
    receipt.logo = await saveReceiptLogo(payload.receipt.logo, tenantId);
  } else {
    receipt.logo = current.receipt?.logo || null;
  }

  const item = {
    PK: tenantPk(tenantId),
    SK: SETTINGS_SK,
    entityType: 'TENANT_SETTINGS',
    tenant_id: String(tenantId),
    business_name:
      payload.businessName != null ? String(payload.businessName).trim() : current.businessName,
    currency_code: currencyCode,
    currency_symbol: currencySymbol,
    country_code: countryCode,
    tax_rate: Number.isFinite(taxRate) ? Math.min(100, Math.max(0, taxRate)) : 0,
    tax_mode: taxMode,
    low_stock_threshold: Number.isFinite(lowStockThreshold) ? lowStockThreshold : DEFAULTS.lowStockThreshold,
    receipt,
    receipt_footer: receipt.footer,
    dashboard_widgets: dashboardWidgets,
    discount_limits: discountLimits,
    refund_window_days: refundWindowDays,
    cash_refund_approval_threshold: cashRefundApprovalThreshold,
    cancel_grace_minutes: cancelGraceMinutes,
    updatedAt: new Date().toISOString(),
  };

  await getDynamoClient().send(
    new PutCommand({
      TableName: databaseConfig.dynamodb.tableName,
      Item: item,
    })
  );

  const nextName = item.business_name;
  if (payload.businessName != null && nextName) {
    await authDynamo.updateTenantDisplayName(tenantId, nextName);
  }

  return getForTenant(tenantId);
}

module.exports = {
  CURRENCIES,
  getForTenant,
  updateForTenant,
};
