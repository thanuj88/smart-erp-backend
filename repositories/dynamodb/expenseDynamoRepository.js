const BaseDynamoRepository = require('./baseDynamoRepository');
const ENTITY = require('../entityTypes');

class ExpenseDynamoRepository extends BaseDynamoRepository {
  constructor() {
    super(ENTITY.EXPENSE);
  }

  async getAll(tenantId) {
    return this.queryByTenant(tenantId, {
      sort: (a, b) => {
        const byDate = String(b.expense_date || '').localeCompare(String(a.expense_date || ''));
        if (byDate !== 0) return byDate;
        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
      },
    });
  }

  async create(tenantId, data) {
    const id = data.id || `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    await this.put(tenantId, id, {
      category: data.category,
      amount: data.amount,
      expense_date: data.expense_date,
      note: data.note || null,
      recorded_by: data.recorded_by || null,
      recorded_by_name: data.recorded_by_name || null,
      tenant_id: tenantId,
    });
    return this.getById(tenantId, id);
  }

  async update(tenantId, id, data) {
    const existing = await super.getById(tenantId, id);
    if (!existing) return null;
    await super.update(tenantId, id, {
      category: data.category ?? existing.category,
      amount: data.amount ?? existing.amount,
      expense_date: data.expense_date ?? existing.expense_date,
      note: data.note !== undefined ? data.note : existing.note,
    });
    return this.getById(tenantId, id);
  }
}

module.exports = new ExpenseDynamoRepository();
