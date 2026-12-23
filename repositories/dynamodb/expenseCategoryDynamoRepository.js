const BaseDynamoRepository = require('./baseDynamoRepository');
const ENTITY = require('../entityTypes');
const { DEFAULT_EXPENSE_CATEGORIES } = require('../../utils/expenses');

class ExpenseCategoryDynamoRepository extends BaseDynamoRepository {
  constructor() {
    super(ENTITY.EXPENSE_CATEGORY);
  }

  async getAll(tenantId) {
    await this.ensureDefaults(tenantId);
    return this.queryByTenant(tenantId, {
      sort: (a, b) => {
        const order = { rent: 0, electricity: 1, miscellaneous: 2 };
        const aBuilt = Boolean(a.built_in);
        const bBuilt = Boolean(b.built_in);
        if (aBuilt !== bBuilt) return aBuilt ? -1 : 1;
        if (aBuilt && bBuilt) return (order[a.id] ?? 99) - (order[b.id] ?? 99);
        return String(a.name || '').localeCompare(String(b.name || ''));
      },
    });
  }

  async ensureDefaults(tenantId) {
    const existing = await this.queryByTenant(tenantId);
    const ids = new Set(existing.map((row) => String(row.id)));
    for (const category of DEFAULT_EXPENSE_CATEGORIES) {
      if (ids.has(category.id)) continue;
      try {
        await this.create(tenantId, category.id, {
          name: category.name,
          built_in: true,
          tenant_id: tenantId,
        });
      } catch (error) {
        if (error?.name !== 'ConditionalCheckFailedException') throw error;
      }
    }
  }

  async createCategory(tenantId, data) {
    await this.ensureDefaults(tenantId);
    const existing = await this.getById(tenantId, data.id);
    if (existing) return { conflict: true, category: existing };
    const rows = await this.queryByTenant(tenantId);
    const sameName = rows.find(
      (row) => String(row.name || '').trim().toLowerCase() === String(data.name).trim().toLowerCase()
    );
    if (sameName) return { conflict: true, category: sameName };
    const category = await this.create(tenantId, data.id, {
      name: data.name,
      built_in: false,
      tenant_id: tenantId,
    });
    return { conflict: false, category };
  }
}

module.exports = new ExpenseCategoryDynamoRepository();
