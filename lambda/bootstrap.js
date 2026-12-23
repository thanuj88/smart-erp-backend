/**
 * Runs once after each deployment that changes the code: seeds RBAC roles, SaaS plans and the
 * platform super admin (from SUPER_ADMIN_PASSWORD in Parameter Store). Every step is idempotent.
 * The table itself is created by the infrastructure stack, not here.
 */
const { loadParameters } = require('./parameters');

exports.handler = async () => {
  await loadParameters();
  const seedDynamo = require('../scripts/seedDynamo');
  await seedDynamo();
  return { seeded: true };
};
