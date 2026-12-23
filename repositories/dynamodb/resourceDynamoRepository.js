const BaseDynamoRepository = require('./baseDynamoRepository');
const ENTITY = require('../entityTypes');

class ResourceDynamoRepository extends BaseDynamoRepository {
  constructor() {
    super(ENTITY.RESOURCE);
  }

  async getAll(tenantId) {
    return this.queryByTenant(tenantId, {
      sort: (a, b) => (a.name || '').localeCompare(b.name || ''),
    });
  }

  async create(tenantId, data) {
    const id = data.id || `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    await this.put(tenantId, id, { ...data, id: String(id), tenant_id: String(tenantId) });
    return this.getById(tenantId, id);
  }
}

module.exports = new ResourceDynamoRepository();
