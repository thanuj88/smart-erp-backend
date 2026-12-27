const harness = require('./helpers/dynamoTestTable');
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { QueryCommand } = require('@aws-sdk/lib-dynamodb');
const orders = require('../repositories/dynamodb/orderDynamoRepository');
const authDynamo = require('../repositories/dynamodb/authDynamoRepository');
const platformDynamo = require('../repositories/dynamodb/platformDynamoRepository');
const rbacDynamo = require('../repositories/dynamodb/rbacDynamoRepository');

/** Answers each Query one item at a time, as DynamoDB does when a result is cut into pages. */
async function withPagedQueries(client, itemsFor, run) {
  const originalSend = client.send;
  client.send = async (command) => {
    assert.equal(command.constructor.name, 'QueryCommand');
    const values = command.input.ExpressionAttributeValues;
    const items = itemsFor(values[':pk'], values[':sk']);
    const index = command.input.ExclusiveStartKey?.index || 0;
    return {
      Items: items.slice(index, index + 1),
      ...(index + 1 < items.length ? { LastEvaluatedKey: { index: index + 1 } } : {}),
    };
  };
  try {
    return await run();
  } finally {
    client.send = originalSend;
  }
}

test('permissions, roles and plans are read past the first page', async () => {
  const three = (pk, prefix) => [1, 2, 3].map((n) => ({ code: `${prefix}${n}`, category: 'c', price_monthly: n }));

  const permissions = await withPagedQueries(rbacDynamo.client, three, () => rbacDynamo.listPermissions());
  const roles = await withPagedQueries(rbacDynamo.client, three, () => rbacDynamo.listRoles());
  const plans = await withPagedQueries(platformDynamo.client, three, () => platformDynamo.listPlans());

  assert.equal(permissions.length, 3);
  assert.equal(roles.length, 3);
  assert.equal(plans.length, 3);
});

test('tenant discovery reads every page of shop refs and users', async () => {
  const itemsFor = (pk, sk) =>
    (sk === 'TENANT_REF#' ? ['ref-a', 'ref-b'] : ['user-a', 'user-b']).map((tenantId) => ({ tenantId }));

  const ids = await withPagedQueries(authDynamo.client, itemsFor, () => authDynamo._listTenantIds());

  for (const id of ['ref-a', 'ref-b', 'user-a', 'user-b']) assert.ok(ids.includes(id), id);
});

describe('a shop with more than 1 MB of sales', () => {
  const SHOP = 'shop-large';
  const COUNT = 600;
  const receiptNote = 'x'.repeat(4 * 1024);
  let ready = false;
  let admin;

  before(async () => {
    ready = await harness.isReachable();
    if (!ready) return;
    admin = await harness.createTable();

    const saleDate = new Date().toISOString();
    for (let start = 0; start < COUNT; start += 50) {
      await Promise.all(
        Array.from({ length: 50 }, (_, offset) => {
          const n = start + offset + 1;
          const id = `s${String(n).padStart(4, '0')}`;
          return orders.put(SHOP, id, {
            order_number: `ORD${String(n).padStart(6, '0')}`,
            item_name: 'Rice',
            quantity: 2,
            total: n,
            buying_price: 1,
            profit: n - 2,
            payment_type: 'cash',
            sale_date: saleDate,
            note: receiptNote,
          });
        })
      );
    }
  });

  after(async () => {
    if (ready) await harness.dropTable(admin);
  });

  // Totals run 1..600.
  const REVENUE = (COUNT * (COUNT + 1)) / 2;
  const PROFIT = REVENUE - 2 * COUNT;

  const live = (name, fn) => test(name, async (t) => {
    if (!ready) return t.skip('DynamoDB Local is not running');
    return fn(t);
  });

  live('does not fit in one DynamoDB query', async () => {
    const page = await orders.client.send(
      new QueryCommand({
        TableName: orders.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': orders.pk(SHOP), ':sk': 'ORDER#' },
      })
    );
    assert.ok(page.LastEvaluatedKey);
    assert.ok(page.Items.length < COUNT);
  });

  live('returns every sale, including the last ones by key', async () => {
    const sales = await orders.getAll(SHOP);
    assert.equal(sales.length, COUNT);
    assert.equal(new Set(sales.map((sale) => sale.id)).size, COUNT);
    assert.ok(sales.some((sale) => sale.order_number === 'ORD000600'));
    assert.equal((await orders.findByOrderNumber(SHOP, 'ORD000600')).length, 1);
  });

  live('reports totals over every sale', async () => {
    for (const summary of [await orders.getOverallSummary(SHOP), await orders.getSummaryByRange(SHOP, '1M')]) {
      assert.equal(summary.total_sales, COUNT);
      assert.equal(summary.total_revenue, REVENUE);
      assert.equal(summary.total_profit, PROFIT);
      assert.equal(summary.total_items_sold, 2 * COUNT);
      assert.equal(summary.total_purchase, 2 * COUNT);
    }
    const [top] = await orders.getTopProducts(SHOP, '1M', 5);
    assert.deepEqual(top, { name: 'Rice', qty: 2 * COUNT, total_sales: REVENUE, sale_count: COUNT });
  });
});
