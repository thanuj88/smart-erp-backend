const { getExpenseRepository, getExpenseCategoryRepository } = require('../repositories/factory');

class ExpenseService {
  constructor(repo = getExpenseRepository(), categoryRepo = getExpenseCategoryRepository()) {
    this.repo = repo;
    this.categoryRepo = categoryRepo;
  }

  getCategories(tenantId) {
    return this.categoryRepo.getAll(tenantId);
  }

  createCategory(tenantId, data) {
    return this.categoryRepo.createCategory(tenantId, data);
  }

  getAll(tenantId) {
    return this.repo.getAll(tenantId);
  }

  getById(tenantId, id) {
    return this.repo.getById(tenantId, id);
  }

  create(tenantId, data) {
    return this.repo.create(tenantId, data);
  }

  update(tenantId, id, data) {
    return this.repo.update(tenantId, id, data);
  }

  delete(tenantId, id) {
    return this.repo.delete(tenantId, id);
  }
}

module.exports = new ExpenseService();
