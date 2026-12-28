const { PutCommand, GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const queryAllItems = require('./queryAllItems');
const bcrypt = require('bcryptjs');
const { getDynamoClient } = require('../../config/dynamodb');
const databaseConfig = require('../../config/dataStore');
const { tenantPk } = require('../../utils/tenant');
const {
  PLATFORM_INDEX_PK,
  PLATFORM_INDEX_PKS,
} = require('../../utils/platformKeys');
const authConfig = require('../../config/auth');
const { ROLES, normalizeRole } = require('../../config/permissions');
const authDynamo = require('./authDynamoRepository');
const ENTITY = require('../entityTypes');
const { normalizeEmail } = require('../../utils/staffUsername');
const {
  readBusinessType,
  sanitizeAddons,
  tenantModuleView,
  normalizeStoredType,
} = require('../../config/businessTypes');
const { readVenueType, normalizeStoredVenue } = require('../../config/venueTypes');
const { sanitizeFeatures } = require('../../config/features');

function planView(item) {
  return {
    code: item.code,
    name: item.name,
    description: item.description,
    price_monthly: item.price_monthly,
    max_users: item.max_users,
    max_tellers: item.max_tellers ?? null,
    max_managers: item.max_managers ?? null,
    max_accountants: item.max_accountants ?? null,
    max_resources: item.max_resources ?? null,
    features: Array.isArray(item.features) ? item.features : [],
  };
}

const META_SK = 'METADATA';
const TRIAL_SK = 'TRIAL';
const SUBSCRIPTION_SK = 'SUBSCRIPTION';

const DEFAULT_PLANS = [
  {
    code: 'trial',
    name: 'Free Trial',
    description: `${authConfig.trialDays}-day trial for new stores`,
    price_monthly: 0,
    max_users: 5,
    max_tellers: 2,
    max_managers: 1,
    max_accountants: 0,
  },
  {
    code: 'starter',
    name: 'Starter',
    description: 'Small shop plan',
    price_monthly: 29,
    max_users: 10,
    max_tellers: 5,
    max_managers: 2,
    max_accountants: 1,
  },
  {
    code: 'business',
    name: 'Business',
    description: 'Growing business plan',
    price_monthly: 79,
    max_users: 25,
    max_tellers: 15,
    max_managers: 5,
    max_accountants: 3,
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    description: 'Unlimited features',
    price_monthly: 199,
    max_users: null,
    max_tellers: null,
    max_managers: null,
    max_accountants: null,
  },
];

class PlatformDynamoRepository {
  constructor() {
    this.client = getDynamoClient();
    this.tableName = databaseConfig.dynamodb.tableName;
  }

  async _tenantRefPut(tenantId, name, slug, status, businessType = 'retail', venueType = null) {
    const business_type = normalizeStoredType(businessType);
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: PLATFORM_INDEX_PK,
          SK: `TENANT_REF#${tenantId}`,
          entityType: 'TENANT_REF',
          tenantId: String(tenantId),
          name,
          slug,
          status,
          business_type,
          venue_type: business_type === 'booking' ? normalizeStoredVenue(venueType) : null,
          updatedAt: new Date().toISOString(),
        },
      })
    );
  }

  async _countUsersForTenant(tenantId) {
    const users = await authDynamo.users.queryByTenant(tenantId, {
      filter: (u) => !u.deleted_at,
    });
    return users.length;
  }

  async _queryIndexPrefix(pk, skPrefix) {
    return queryAllItems(this.client, {
      TableName: this.tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':pk': pk, ':sk': skPrefix },
    });
  }

  async _collectTenantRefs() {
    const byId = new Map();
    for (const pk of PLATFORM_INDEX_PKS) {
      const items = await this._queryIndexPrefix(pk, 'TENANT_REF#');
      items.forEach((ref) => {
        if (ref.tenantId != null) {
          byId.set(String(ref.tenantId), ref);
        }
      });
    }
    return byId;
  }

  async _discoverTenantIdsFromSlugLookups() {
    const ids = new Set();
    for (const pk of PLATFORM_INDEX_PKS) {
      const items = await this._queryIndexPrefix(pk, 'LOOKUP#SLUG#');
      items.forEach((item) => {
        if (item.tenantId != null) ids.add(String(item.tenantId));
      });
    }
    return ids;
  }

  async _ensureTenantRefOnPlatformIndex(tenantId, ref, meta) {
    const existing = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: PLATFORM_INDEX_PK, SK: `TENANT_REF#${tenantId}` },
      })
    );
    if (existing.Item) return;
    await this._tenantRefPut(
      tenantId,
      meta?.name || ref?.name || 'Store',
      meta?.slug || ref?.slug || tenantId,
      ref?.status || meta?.status || 'active',
      meta?.business_type || ref?.business_type,
      meta?.venue_type || ref?.venue_type
    );
  }

  async listTenants({ includeDeleted = false } = {}) {
    const refMap = await this._collectTenantRefs();
    const discoveredIds = await this._discoverTenantIdsFromSlugLookups();
    discoveredIds.forEach((tenantId) => {
      if (!refMap.has(tenantId)) {
        refMap.set(tenantId, {
          tenantId,
          name: null,
          slug: null,
          status: 'active',
        });
      }
    });

    const tenants = await Promise.all(
      [...refMap.entries()].map(async ([tenantId, ref]) => {
        const meta = await this.client.send(
          new GetCommand({
            TableName: this.tableName,
            Key: { PK: tenantPk(tenantId), SK: META_SK },
          })
        );
        const sub = await this.client.send(
          new GetCommand({
            TableName: this.tableName,
            Key: { PK: tenantPk(tenantId), SK: SUBSCRIPTION_SK },
          })
        );
        const trial = await this.client.send(
          new GetCommand({
            TableName: this.tableName,
            Key: { PK: tenantPk(tenantId), SK: TRIAL_SK },
          })
        );
        if (meta.Item) {
          await this._ensureTenantRefOnPlatformIndex(tenantId, ref, meta.Item);
        }

        return {
          id: tenantId,
          name: meta.Item?.name || ref.name,
          slug: meta.Item?.slug || ref.slug,
          status: meta.Item?.status || ref.status || 'active',
          plan_code: sub.Item?.plan_code,
          subscription_status: sub.Item?.status,
          subscription_ends_at: sub.Item?.ends_at,
          trial_status: trial.Item?.status,
          trial_ends_at: trial.Item?.ends_at,
          user_count: await this._countUsersForTenant(tenantId),
          created_at: meta.Item?.createdAt || ref.createdAt,
          ...tenantModuleView(meta.Item || ref),
        };
      })
    );
    return tenants
      .filter((t) => includeDeleted || String(t.status || '').toLowerCase() !== 'deleted')
      .filter((t) => t.name || t.slug)
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async getTenant(id) {
    const meta = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: tenantPk(id), SK: META_SK },
      })
    );
    if (!meta.Item) return null;
    const sub = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: tenantPk(id), SK: SUBSCRIPTION_SK },
      })
    );
    const branches = await authDynamo.branches.queryByTenant(id);
    return {
      id,
      name: meta.Item.name,
      slug: meta.Item.slug,
      status: meta.Item.status,
      plan_code: sub.Item?.plan_code,
      subscription_status: sub.Item?.status,
      subscription_ends_at: sub.Item?.ends_at,
      branches,
      ...tenantModuleView(meta.Item),
    };
  }

  async createTenant({
    name,
    slug,
    planCode,
    adminUsername,
    adminEmail,
    adminPassword,
    adminFullName,
    adminPinHash,
    businessType,
    venueType,
    enabledModules,
  }) {
    const business_type = readBusinessType(businessType);
    const venue_type = readVenueType(venueType, business_type);
    const ownerEmail = normalizeEmail(adminEmail);
    if (!ownerEmail) throw new Error('Admin email is required');
    const existingEmail = await authDynamo.findUserByUsernameOrEmail(ownerEmail);
    if (existingEmail) throw new Error('An account with this email already exists');

    const enabled_modules = sanitizeAddons(enabledModules);
    const uniqueSlug = await authDynamo.uniqueSlug(slug || name);
    const ownerUsername =
      adminUsername || (await authDynamo.uniqueUsernameFromEmail({ slug: uniqueSlug }, ownerEmail));
    const plans = await this.listPlans();
    const effectivePlan = plans.find((p) => p.code === (planCode || 'trial'))?.code || 'trial';

    const tenantId = `${Date.now()}`;
    const branchId = `${Date.now()}1`;
    const userId = `${Date.now()}2`;
    const now = new Date().toISOString();
    const endsAt = new Date();
    endsAt.setDate(endsAt.getDate() + authConfig.trialDays);

    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: tenantPk(tenantId),
          SK: META_SK,
          entityType: ENTITY.TENANT,
          name,
          slug: uniqueSlug,
          status: 'active',
          business_type,
          venue_type,
          enabled_modules,
          tenantId,
          createdAt: now,
        },
      })
    );
    await this._tenantRefPut(tenantId, name, uniqueSlug, 'active', business_type, venue_type);

    await authDynamo.branches.put(tenantId, branchId, {
      name: 'Main Branch',
      code: 'MAIN',
      is_default: 1,
    });

    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: tenantPk(tenantId),
          SK: TRIAL_SK,
          entityType: 'TRIAL',
          tenant_id: tenantId,
          started_at: now,
          ends_at: endsAt.toISOString(),
          status: effectivePlan === 'trial' ? 'active' : 'converted',
        },
      })
    );

    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: tenantPk(tenantId),
          SK: SUBSCRIPTION_SK,
          entityType: 'SUBSCRIPTION',
          tenant_id: tenantId,
          plan_code: effectivePlan,
          status: effectivePlan === 'trial' ? 'trialing' : 'active',
          started_at: now,
          ends_at: endsAt.toISOString(),
        },
      })
    );

    const hash = await bcrypt.hash(adminPassword, authConfig.bcryptRounds);
    await authDynamo.users.put(tenantId, userId, {
      tenant_id: tenantId,
      branch_id: branchId,
      username: ownerUsername,
      email: ownerEmail,
      password: hash,
      full_name: adminFullName || ownerUsername,
      role: ROLES.TENANT_ADMIN,
      is_active: 1,
      email_verified_at: now,
      pin_hash: adminPinHash || null,
    });
    await authDynamo._putLookup('USERNAME', ownerUsername, tenantId, userId);
    await authDynamo._putLookup('EMAIL', ownerEmail, tenantId, userId);

    return { tenantId, branchId, userId, slug: uniqueSlug, businessType: business_type, venueType: venue_type };
  }

  async assignTenantPlan(tenantId, planCode) {
    const plans = await this.listPlans();
    if (!plans.find((p) => p.code === planCode)) throw new Error('Plan not found');

    const endsAt = new Date();
    endsAt.setMonth(endsAt.getMonth() + 1);
    const now = new Date().toISOString();

    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: tenantPk(tenantId),
          SK: SUBSCRIPTION_SK,
          entityType: 'SUBSCRIPTION',
          tenant_id: tenantId,
          plan_code: planCode,
          status: 'active',
          started_at: now,
          ends_at: endsAt.toISOString(),
          updatedAt: now,
        },
      })
    );

    const trial = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: tenantPk(tenantId), SK: TRIAL_SK },
      })
    );
    if (trial.Item) {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: tenantPk(tenantId), SK: TRIAL_SK },
          UpdateExpression: 'SET #status = :status, updatedAt = :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':status': planCode === 'trial' ? 'active' : 'converted',
            ':now': now,
          },
        })
      );
    }

    return this.getTenant(tenantId);
  }

  async updateTenantStatus(tenantId, status) {
    const tenant = await this.getTenant(tenantId);
    if (!tenant) throw new Error('Tenant not found');
    const now = new Date().toISOString();

    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: tenantPk(tenantId), SK: META_SK },
        UpdateExpression: 'SET #status = :status, updatedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': status, ':now': now },
      })
    );
    await this._tenantRefPut(tenantId, tenant.name, tenant.slug, status, tenant.business_type, tenant.venue_type);
    return this.getTenant(tenantId);
  }

  async deleteTenant(tenantId) {
    const id = String(tenantId ?? '');
    if (!/^\d+$/.test(id)) {
      throw Object.assign(new Error('Invalid tenant ID'), { status: 400 });
    }
    if (Number(id) === 0) {
      throw Object.assign(new Error('The platform tenant cannot be deleted'), { status: 403 });
    }

    const tenant = await this.getTenant(id);
    if (!tenant) throw Object.assign(new Error('Tenant not found'), { status: 404 });
    if (String(tenant.status || '').toLowerCase() === 'deleted') return tenant;
    return this.updateTenantStatus(id, 'deleted');
  }

  async countSales(tenantId) {
    const orderDynamo = require('./orderDynamoRepository');
    const sales = await orderDynamo.queryByTenant(tenantId);
    const orders = new Set(sales.map((sale) => sale.order_number).filter(Boolean));
    return orders.size;
  }

  async updateBusinessType(tenantId, { businessType, venueType, enabledModules, confirm = false }) {
    const current = await this.getTenant(tenantId);
    if (!current) throw Object.assign(new Error('Tenant not found'), { status: 404 });

    const nextType = businessType == null || businessType === ''
      ? current.business_type
      : readBusinessType(businessType);
    let nextVenue;
    if (venueType !== undefined) nextVenue = readVenueType(venueType, nextType);
    else nextVenue = nextType === 'booking' ? current.venue_type || null : null;
    const nextAddons = enabledModules === undefined
      ? current.enabled_modules || []
      : sanitizeAddons(enabledModules);

    if (nextType !== current.business_type && !confirm) {
      const saleCount = await this.countSales(tenantId);
      if (saleCount > 0) {
        throw Object.assign(
          new Error('This shop already has sales. Confirm to change the business type.'),
          { status: 409, saleCount }
        );
      }
    }

    const now = new Date().toISOString();
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: tenantPk(tenantId), SK: META_SK },
        UpdateExpression: 'SET business_type = :type, venue_type = :venue, enabled_modules = :mods, updatedAt = :now',
        ExpressionAttributeValues: {
          ':type': nextType,
          ':venue': nextVenue,
          ':mods': nextAddons,
          ':now': now,
        },
      })
    );
    await this._tenantRefPut(tenantId, current.name, current.slug, current.status, nextType, nextVenue);
    return this.getTenant(tenantId);
  }

  async setEnabledModules(tenantId, enabledModules) {
    const current = await this.getTenant(tenantId);
    if (!current) throw Object.assign(new Error('Tenant not found'), { status: 404 });
    return this.updateBusinessType(tenantId, {
      businessType: current.business_type,
      venueType: current.venue_type,
      enabledModules,
      confirm: true,
    });
  }

  async listPlans() {
    const items = await this._queryIndexPrefix(PLATFORM_INDEX_PK, 'SAAS_PLAN#');
    return items
      .map((i) => planView(i))
      .sort((a, b) => (a.price_monthly || 0) - (b.price_monthly || 0));
  }

  async getPlanByCode(code) {
    const res = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: PLATFORM_INDEX_PK, SK: `SAAS_PLAN#${code}` },
      })
    );
    if (!res.Item) return null;
    return planView(res.Item);
  }

  async createPlan({
    code,
    name,
    description,
    priceMonthly,
    maxUsers,
    maxTellers,
    maxManagers,
    maxAccountants,
    maxResources,
    features,
  }) {
    const plan = {
      code,
      name,
      description: description || null,
      price_monthly: priceMonthly ?? 0,
      max_users: maxUsers ?? null,
      max_tellers: maxTellers ?? null,
      max_managers: maxManagers ?? null,
      max_accountants: maxAccountants ?? null,
      max_resources: maxResources ?? null,
      features: sanitizeFeatures(features) ?? [],
      is_active: 1,
    };
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: PLATFORM_INDEX_PK,
          SK: `SAAS_PLAN#${code}`,
          entityType: 'SAAS_PLAN',
          ...plan,
          createdAt: new Date().toISOString(),
        },
      })
    );
    return plan;
  }

  async updatePlan(code, data) {
    const existing = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: PLATFORM_INDEX_PK, SK: `SAAS_PLAN#${code}` },
      })
    );
    if (!existing.Item) throw new Error('Plan not found');
    const plan = {
      ...existing.Item,
      name: data.name ?? existing.Item.name,
      description: data.description ?? existing.Item.description,
      price_monthly: data.priceMonthly ?? data.price_monthly ?? existing.Item.price_monthly,
      max_users: data.maxUsers ?? data.max_users ?? existing.Item.max_users,
      max_tellers:
        data.maxTellers !== undefined
          ? data.maxTellers
          : data.max_tellers !== undefined
            ? data.max_tellers
            : existing.Item.max_tellers,
      max_managers:
        data.maxManagers !== undefined
          ? data.maxManagers
          : data.max_managers !== undefined
            ? data.max_managers
            : existing.Item.max_managers,
      max_accountants:
        data.maxAccountants !== undefined
          ? data.maxAccountants
          : data.max_accountants !== undefined
            ? data.max_accountants
            : existing.Item.max_accountants,
      max_resources:
        data.maxResources !== undefined
          ? data.maxResources
          : data.max_resources !== undefined
            ? data.max_resources
            : existing.Item.max_resources ?? null,
      features:
        data.features !== undefined
          ? sanitizeFeatures(data.features)
          : Array.isArray(existing.Item.features)
            ? existing.Item.features
            : [],
      updatedAt: new Date().toISOString(),
    };
    await this.client.send(
      new PutCommand({ TableName: this.tableName, Item: plan })
    );
    return planView(plan);
  }

  async listPlatformUsers() {
    const refMap = await this._collectTenantRefs();
    const tenantIds = [...refMap.keys()];
    if (!tenantIds.includes(String(0))) tenantIds.push(String(0));

    const allUsers = [];
    for (const tenantId of tenantIds) {
      const users = await authDynamo.users.queryByTenant(tenantId, {
        filter: (u) => !u.deleted_at,
      });
      const tenant = tenantId === '0' ? null : await this.getTenant(tenantId);
      users.forEach((u) => {
        const n = authDynamo._normalizeUser(u);
        allUsers.push({
          id: n.id,
          tenant_id: n.tenant_id,
          username: n.username,
          email: n.email,
          full_name: n.full_name,
          role: n.role,
          is_active: n.is_active,
          tenant_name: tenant?.name || 'Platform',
        });
      });
    }
    return allUsers.sort((a, b) =>
      String(a.tenant_name).localeCompare(String(b.tenant_name)) ||
      String(a.username).localeCompare(String(b.username))
    );
  }

  async createPlatformUser({ tenantId, username, email, password, role, fullName, branchId, pinHash }) {
    const normalized = normalizeRole(role);
    if (normalized === ROLES.SUPER_ADMIN && tenantId) {
      throw new Error('Super admin cannot belong to a tenant');
    }

    const hash = await bcrypt.hash(password, authConfig.bcryptRounds);
    const tid = tenantId || 0;
    let resolvedBranch = branchId;
    if (tenantId && !resolvedBranch) {
      const branches = await authDynamo.listBranchesForTenant(tenantId);
      resolvedBranch = branches.find((b) => b.is_default)?.id || branches[0]?.id;
    }

    return authDynamo.createStaffUser({
      tenantId: tid,
      branchId: resolvedBranch,
      username,
      email,
      hashedPassword: hash,
      role: normalized,
      fullName: fullName || username,
      pinHash: pinHash || null,
      isActive: true,
    });
  }

  async updatePlatformUser(id, { role, fullName, isActive, tenantId }) {
    const user = await authDynamo.findUserWithPassword(id);
    if (!user) throw new Error('User not found');
    if (user.role === ROLES.SUPER_ADMIN && role && normalizeRole(role) !== ROLES.SUPER_ADMIN) {
      throw new Error('Cannot change super admin role');
    }
    await authDynamo.updateStaffUser(id, {
      role: role ? normalizeRole(role) : undefined,
      fullName,
      branchId: user.branch_id,
    });
    if (isActive !== undefined) {
      const tid = user.tenant_id ?? 0;
      await authDynamo.users.update(tid, id, { is_active: isActive ? 1 : 0 });
    }
    const updated = await authDynamo.findUserById(id);
    const tenant = updated.tenant_id ? await this.getTenant(updated.tenant_id) : null;
    return {
      ...updated,
      tenant_name: tenant?.name || 'Platform',
    };
  }

  async getReports() {
    const tenants = await this.listTenants();
    const users = await this.listPlatformUsers();
    const byPlan = {};
    tenants.forEach((t) => {
      const code = t.plan_code || 'unknown';
      byPlan[code] = (byPlan[code] || 0) + 1;
    });
    const byRole = {};
    users.forEach((u) => {
      byRole[u.role] = (byRole[u.role] || 0) + 1;
    });
    return {
      tenants: tenants.length,
      activeTenants: tenants.filter((t) => t.status === 'active').length,
      trialing: tenants.filter((t) => t.subscription_status === 'trialing').length,
      users: users.length,
      byPlan: Object.entries(byPlan).map(([plan_code, count]) => ({ plan_code, count })),
      byRole: Object.entries(byRole).map(([role, count]) => ({ role, count })),
      recentTenants: tenants.slice(0, 5).map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        created_at: t.created_at,
      })),
    };
  }

  async seedSaasPlans() {
    const existing = await this.listPlans();
    if (existing.length > 0) {
      const expected = `${authConfig.trialDays}-day trial for new stores`;
      const trial = existing.find((p) => p.code === 'trial');
      if (trial && trial.description !== expected) {
        await this.updatePlan('trial', { description: expected });
      }
      return false;
    }
    const now = new Date().toISOString();
    for (const plan of DEFAULT_PLANS) {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: PLATFORM_INDEX_PK,
            SK: `SAAS_PLAN#${plan.code}`,
            entityType: 'SAAS_PLAN',
            ...plan,
            is_active: 1,
            createdAt: now,
          },
        })
      );
    }
    return true;
  }
}

module.exports = new PlatformDynamoRepository();
