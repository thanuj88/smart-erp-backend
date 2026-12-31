const productDynamo = require('./dynamodb/productDynamoRepository');
const categoryDynamo = require('./dynamodb/categoryDynamoRepository');
const promotionDynamo = require('./dynamodb/promotionDynamoRepository');
const customerDynamo = require('./dynamodb/customerDynamoRepository');
const orderDynamo = require('./dynamodb/orderDynamoRepository');
const installmentPlanDynamo = require('./dynamodb/installmentPlanDynamoRepository');
const installmentPaymentDynamo = require('./dynamodb/installmentPaymentDynamoRepository');
const installmentSettingDynamo = require('./dynamodb/installmentSettingDynamoRepository');
const authDynamo = require('./dynamodb/authDynamoRepository');
const rbacDynamo = require('./dynamodb/rbacDynamoRepository');
const platformDynamo = require('./dynamodb/platformDynamoRepository');
const activityLogDynamo = require('./dynamodb/activityLogDynamoRepository');
const resourceDynamo = require('./dynamodb/resourceDynamoRepository');
const packageDynamo = require('./dynamodb/packageDynamoRepository');
const bookingDynamo = require('./dynamodb/bookingDynamoRepository');
const expenseDynamo = require('./dynamodb/expenseDynamoRepository');
const expenseCategoryDynamo = require('./dynamodb/expenseCategoryDynamoRepository');
const tenantDataResetDynamo = require('./dynamodb/tenantDataResetDynamoRepository');

let authRepositoryInstance;

module.exports = {
  getAuthRepository: () => {
    if (!authRepositoryInstance) authRepositoryInstance = authDynamo;
    return authRepositoryInstance;
  },
  getProductRepository: () => productDynamo,
  getCategoryRepository: () => categoryDynamo,
  getPromotionRepository: () => promotionDynamo,
  getCustomerRepository: () => customerDynamo,
  getOrderRepository: () => orderDynamo,
  getInstallmentPlanRepository: () => installmentPlanDynamo,
  getInstallmentPaymentRepository: () => installmentPaymentDynamo,
  getInstallmentSettingRepository: () => installmentSettingDynamo,
  getRbacRepository: () => rbacDynamo,
  getPlatformRepository: () => platformDynamo,
  getActivityLogRepository: () => activityLogDynamo,
  getResourceRepository: () => resourceDynamo,
  getPackageRepository: () => packageDynamo,
  getBookingRepository: () => bookingDynamo,
  getExpenseRepository: () => expenseDynamo,
  getExpenseCategoryRepository: () => expenseCategoryDynamo,
  getTenantDataResetRepository: () => tenantDataResetDynamo,
};
