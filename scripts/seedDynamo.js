require('dotenv').config();

const bcrypt = require('bcryptjs');

const authConfig = require('../config/auth');

const secrets = require('../config/secrets');

const { ROLES } = require('../config/permissions');

const authDynamo = require('../repositories/dynamodb/authDynamoRepository');

const platformDynamo = require('../repositories/dynamodb/platformDynamoRepository');

const permissionService = require('../services/permissionService');

const tokenService = require('../services/tokenService');

const { buildStaffUsername } = require('../utils/staffUsername');



const PLATFORM_TENANT = 0;



const DEMO_TENANT_SLUG = 'brightmart';

const DEMO_STAFF = [

  {

    local: 'teller',

    role: ROLES.TELLER,

    password: process.env.DEMO_TELLER_PASSWORD || 'teller123',

    // No default PIN. Only seeded when DEMO_TELLER_PIN is set and passes the PIN policy.
    pin: (() => {
      const candidate = process.env.DEMO_TELLER_PIN;
      if (!candidate) return null;
      const problem = require('../utils/pin').pinProblem(candidate);
      if (problem) {
        console.warn(`DEMO_TELLER_PIN ignored: ${problem}`);
        return null;
      }
      return candidate;
    })(),

    fullName: 'Demo Teller',

  },

  {

    local: 'manager',

    role: ROLES.MANAGER,

    password: process.env.DEMO_MANAGER_PASSWORD || 'manager123',

    fullName: 'Demo Manager',

  },

  {

    local: 'accountant',

    role: ROLES.ACCOUNTANT,

    password: process.env.DEMO_ACCOUNTANT_PASSWORD || 'accountant123',

    fullName: 'Demo Accountant',

  },

];



async function ensureSuperAdmin() {

  const existing = await authDynamo.findUserByUsernameOrEmail('superadmin@platform.local');

  if (existing) return false;

  // A deployed environment never gets the well-known demo password. The platform owner has to
  // choose SUPER_ADMIN_PASSWORD (12+ characters) before the first boot.
  if (!secrets.isLocalEnvironment() && !secrets.isStrongAdminPassword(process.env.SUPER_ADMIN_PASSWORD)) {
    console.warn(
      'Super admin not created: set SUPER_ADMIN_PASSWORD (at least 12 characters, not the demo value) and restart.'
    );
    return false;
  }



  const hashed = bcrypt.hashSync(

    process.env.SUPER_ADMIN_PASSWORD || 'superadmin123',

    authConfig.bcryptRounds

  );

  const userId = `sa${Date.now()}`;

  await authDynamo.users.put(PLATFORM_TENANT, userId, {

    tenant_id: null,

    username: 'superadmin',

    email: 'superadmin@platform.local',

    password: hashed,

    full_name: 'Platform Super Admin',

    role: ROLES.SUPER_ADMIN,

    is_active: 1,

    email_verified_at: new Date().toISOString(),

  });

  await authDynamo._putLookup('USERNAME', 'superadmin', PLATFORM_TENANT, userId);

  await authDynamo._putLookup('EMAIL', 'superadmin@platform.local', PLATFORM_TENANT, userId);

  console.log('Super admin created (email: superadmin@platform.local)');

  return true;

}



function localDemoPin(envName, fallback) {
  if (!secrets.isLocalEnvironment()) return null;
  const candidate = process.env[envName] || fallback || '';
  if (!candidate) return null;
  const problem = require('../utils/pin').pinProblem(candidate);
  if (problem) {
    console.warn(`${envName} ignored: ${problem}`);
    return null;
  }
  return candidate;
}

async function ensureDemoAdminPin(user) {
  const pin = localDemoPin('DEMO_ADMIN_PIN', '482916');
  if (!pin || !user) return;
  const credentials = await authDynamo.findUserWithPassword(user.id, user.tenant_id);
  if (!credentials || credentials.pin_hash) return;
  await authDynamo.setUserPin(user.id, await tokenService.hashPin(pin));
  console.log('  Tenant admin PIN set');
}

async function ensureDemoTenant() {

  // Demo shop, demo staff and their known passwords exist for local development only.
  if (!secrets.isLocalEnvironment()) return false;

  const existingAdmin = await authDynamo.findUserByUsernameOrEmail('admin@brightmart.local');

  if (existingAdmin) {
    await ensureDemoAdminPin(existingAdmin);
    return false;
  }



  const adminPassword = process.env.DEMO_ADMIN_PASSWORD || 'admin123';
  const adminPin = localDemoPin('DEMO_ADMIN_PIN', '482916');

  const result = await platformDynamo.createTenant({

    name: 'Bright Mart',

    slug: DEMO_TENANT_SLUG,

    planCode: 'business',

    adminUsername: 'admin',

    adminEmail: 'admin@brightmart.local',

    adminPassword,

    adminFullName: 'Tenant Admin',

    adminPinHash: adminPin ? await tokenService.hashPin(adminPin) : null,

  });



  const tenantId = result.tenantId;

  const branchId = result.branchId;

  const tenantMeta = await authDynamo.getTenantMeta(tenantId);



  console.log(`Demo tenant created: ${result.slug} (id: ${tenantId})`);

  console.log('  Tenant admin: admin@brightmart.local (password: see backend/DYNAMODB.md or DEMO_ADMIN_PASSWORD)');



  for (const staff of DEMO_STAFF) {

    const username = buildStaffUsername(tenantMeta, staff.local);
    const email = `${staff.local}@${DEMO_TENANT_SLUG}.local`;

    const taken = await authDynamo.findUserByUsernameOrEmail(email);

    if (taken) continue;



    const pinHash = staff.pin ? await tokenService.hashPin(staff.pin) : null;

    await authDynamo.createStaffUser({

      tenantId,

      branchId,

      username,

      email,

      hashedPassword: bcrypt.hashSync(staff.password, authConfig.bcryptRounds),

      role: staff.role,

      fullName: staff.fullName,

      pinHash,

      isActive: true,

    });



    // Passwords and PINs are never printed.

    console.log(`  ${staff.role}: ${email}`);

  }



  return true;

}



async function seedDynamo() {

  const rbacSeeded = await permissionService.ensureSeeded();

  if (rbacSeeded) console.log('RBAC roles and capabilities seeded.');



  const plansSeeded = await platformDynamo.seedSaasPlans();

  if (plansSeeded) console.log('SaaS plans seeded.');



  await ensureSuperAdmin();

  await ensureDemoTenant();

  try {
    const seedBrightMartCatalog = require('./seedBrightMartCatalog');
    if (secrets.isLocalEnvironment()) await seedBrightMartCatalog();
  } catch (err) {
    console.warn('Bright Mart catalog seed skipped:', err.message);
  }

}



if (require.main === module) {

  const initDynamoTable = require('./initDynamoTable');

  initDynamoTable()

    .then(() => seedDynamo())

    .then(() => process.exit(0))

    .catch((err) => {

      console.error(err);

      process.exit(1);

    });

}



module.exports = seedDynamo;


