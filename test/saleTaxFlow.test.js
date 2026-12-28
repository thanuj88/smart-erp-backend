const harness = require('./helpers/dynamoTestTable');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

let ready = false;
let admin;
let products;
let orders;
let settings;
let installmentSettings;
let tenantSeq = 9300;

const user = { id: 'teller-1', username: 'ada', role: 'teller' };

before(async () => {
  ready = await harness.isReachable();
  if (!ready) return;
  admin = await harness.createTable();
  products = require('../repositories/dynamodb/productDynamoRepository');
  orders = require('../repositories/dynamodb/orderDynamoRepository');
  settings = require('../services/tenantSettingsService');
  installmentSettings = require('../repositories/dynamodb/installmentSettingDynamoRepository');
});

after(async () => {
  if (!ready) return;
  await harness.dropTable(admin);
  orders.client.destroy();
});

const it = (name, fn) =>
  test(name, async (t) => {
    if (!ready) return t.skip('DynamoDB Local is not running');
    return fn(t);
  });

async function seedShop(tenantId, taxMode, taxRate) {
  await products.create(tenantId, {
    id: 'rice',
    name: 'Rice',
    sellingPrice: 10,
    buyingPrice: 6,
    quantity: 20,
  });
  await settings.updateForTenant(tenantId, { taxMode, taxRate, businessName: 'Tax Shop' });
}

it('exclusive cash sale, return, and report agree to the cent', async () => {
  const tenantId = (tenantSeq += 1);
  await seedShop(tenantId, 'exclusive', 10);

  const sale = await orders.processCashSale(tenantId, user, {
    lines: [{ itemId: 'rice', quantity: 2 }],
    idempotencyKey: `tax-cash-${tenantId}`,
  });

  assert.equal(sale.total, 22);
  assert.equal(sale.charges.taxAmount, 2);
  assert.equal(sale.charges.grandTotal, 22);
  assert.equal(sale.sales[0].tax_rate, 10);
  assert.equal(sale.sales[0].tax_amount, 2);
  assert.equal(sale.sales[0].total, 22);
  assert.equal(sale.sales[0].profit, 8);

  const summary = await orders.getDailySummary(tenantId, user.id, true);
  assert.equal(summary.total_revenue, 22);
  assert.equal(summary.total_tax, 2);
  assert.equal(summary.total_profit, 8);

  const returned = await orders.processReturn(tenantId, user, {
    orderNumber: sale.order_number,
    lines: [{ saleId: sale.sales[0].id, quantity: 2 }],
    returnType: 'cash',
    reason: 'Changed mind',
  });
  assert.equal(returned.refund_value, 22);
  assert.equal(returned.refund_tax, 2);
  assert.equal(returned.refund_cash, 22);

  const afterReturn = await orders.getDailySummary(tenantId, user.id, true);
  assert.equal(afterReturn.total_revenue, 0);
  assert.equal(afterReturn.total_tax, 0);
  assert.equal(afterReturn.total_profit, 0);
});

it('inclusive installment sale stores tax on the lines and keeps it out of profit', async () => {
  const tenantId = (tenantSeq += 1);
  await seedShop(tenantId, 'inclusive', 10);
  await installmentSettings.upsert(tenantId, 3, 0);

  const sale = await orders.processInstallmentSale(tenantId, user, {
    lines: [{ itemId: 'rice', quantity: 1 }],
    customer: { name: 'Ada', phone: '0770000001', idCardNo: '901234567V' },
    includeWitness: false,
    downPayment: 4,
    installmentMonths: 3,
  });

  assert.equal(sale.total, 10);
  assert.equal(sale.charges.taxAmount, 0.91);
  assert.equal(sale.sales[0].tax_amount, 0.91);
  assert.equal(sale.sales[0].total, 10);
  assert.equal(sale.sales[0].profit, 3.09);
  assert.equal(sale.plan.total_amount, 10);
});

it('session checkout cash sale applies exclusive tax to service lines', async () => {
  const tenantId = (tenantSeq += 1);
  await seedShop(tenantId, 'exclusive', 8);

  const sale = await orders.processCashSale(tenantId, user, {
    lines: [
      {
        lineType: 'service',
        name: '1 hour',
        unitPrice: 20,
        quantity: 1,
        bookingId: 'b1',
      },
    ],
    idempotencyKey: `tax-session-${tenantId}`,
  });

  assert.equal(sale.charges.taxAmount, 1.6);
  assert.equal(sale.total, 21.6);
  assert.equal(sale.sales[0].tax_amount, 1.6);
  assert.equal(sale.sales[0].profit, 20);
});

it('booking payments report the amount collected without adding tax on top', async () => {
  const tenantId = (tenantSeq += 1);
  await seedShop(tenantId, 'exclusive', 8);

  const sale = await orders.processCashSale(tenantId, user, {
    lines: [{
      lineType: 'service',
      name: 'Birthday package advance',
      unitPrice: 2500,
      quantity: 1,
      bookingId: 'booking-1',
      categoryName: 'Bookings',
      paymentMethod: 'card',
    }],
    idempotencyKey: `tax-booking-${tenantId}`,
    taxMode: 'inclusive',
  });

  assert.equal(sale.total, 2500);
  assert.equal(sale.charges.taxMode, 'inclusive');
  assert.equal(sale.sales[0].booking_id, 'booking-1');
  assert.equal(sale.sales[0].payment_type, 'card');
  const summary = await orders.getDailySummary(tenantId, user.id, true);
  assert.equal(summary.total_revenue, 2500);
});
