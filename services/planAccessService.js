const { getAuthRepository, getPlatformRepository } = require('../repositories/factory');
const { FEATURE_KEYS, FEATURES } = require('../config/features');
const { featuresForPlan } = require('../config/planFeatures');

function listedFeatures(plan) {
  if (!plan || !Array.isArray(plan.features)) return null;
  return plan.features.filter((key) => FEATURE_KEYS.includes(key));
}

/**
 * A plan with no features field, or an empty list, allows every catalog key.
 * Missing new fields must behave as before.
 */
function resolvePlanFeatures(plan) {
  const listed = listedFeatures(plan);
  if (!listed || listed.length === 0) return [...FEATURE_KEYS];
  return listed;
}

function planHasFeature(plan, key) {
  if (!key) return true;
  if (key === 'export') return featuresForPlan(plan?.code).includes('export');
  if (!FEATURE_KEYS.includes(key)) return true;
  return resolvePlanFeatures(plan).includes(key);
}

async function getPlanForTenant(tenantId) {
  if (tenantId == null || tenantId === '' || String(tenantId) === '0') return null;
  const subscription = await getAuthRepository().getSubscriptionForTenant(tenantId);
  const code = subscription?.plan_code;
  if (!code) return null;
  return getPlatformRepository().getPlanByCode(code);
}

async function tenantHasFeature(tenantId, key) {
  if (tenantId == null || tenantId === '' || String(tenantId) === '0') return true;
  const plan = await getPlanForTenant(tenantId);
  // No plan record: keep the previous ungated behaviour.
  if (!plan) {
    if (key === 'export') {
      const subscription = await getAuthRepository().getSubscriptionForTenant(tenantId);
      return featuresForPlan(subscription?.plan_code).includes('export');
    }
    return true;
  }
  return planHasFeature(plan, key);
}

async function featuresForTenant(tenantId) {
  if (tenantId == null || tenantId === '' || String(tenantId) === '0') {
    return [...FEATURE_KEYS, 'export'];
  }
  const subscription = await getAuthRepository().getSubscriptionForTenant(tenantId);
  const plan = subscription?.plan_code
    ? await getPlatformRepository().getPlanByCode(subscription.plan_code)
    : null;
  const keys = plan ? resolvePlanFeatures(plan) : [...FEATURE_KEYS];
  const exportKeys = featuresForPlan(subscription?.plan_code);
  return [...keys, ...exportKeys];
}

async function assertTenantHasFeature(tenantId, key) {
  if (await tenantHasFeature(tenantId, key)) return;
  const err = new Error('This feature is not included in your plan');
  err.status = 403;
  err.statusCode = 403;
  err.feature = key;
  throw err;
}

module.exports = {
  FEATURES,
  listedFeatures,
  resolvePlanFeatures,
  planHasFeature,
  getPlanForTenant,
  tenantHasFeature,
  featuresForTenant,
  assertTenantHasFeature,
};
