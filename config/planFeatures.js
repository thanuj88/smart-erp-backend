/**
 * Which paid features each SaaS plan includes, keyed by plan code.
 * A plan that is not listed here (trial, starter, custom plans) includes none of them.
 */
const FEATURES = {
  EXPORT: 'export',
};

const FEATURES_BY_PLAN = {
  business: [FEATURES.EXPORT],
  enterprise: [FEATURES.EXPORT],
};

function featuresForPlan(planCode) {
  return [...(FEATURES_BY_PLAN[planCode] || [])];
}

module.exports = { FEATURES, featuresForPlan };
