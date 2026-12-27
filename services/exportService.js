const {
  getOrderRepository,
  getProductRepository,
  getCategoryRepository,
  getCustomerRepository,
  getExpenseRepository,
  getExpenseCategoryRepository,
  getInstallmentPlanRepository,
  getInstallmentPaymentRepository,
} = require('../repositories/factory');
const returnRepository = require('../repositories/dynamodb/returnDynamoRepository');
const { PERMISSIONS, userHasAnyPermission } = require('../config/permissions');
const { isAdminUser, canViewReports } = require('../middleware/auth');
const { canSeeCost, canSeeProfit } = require('../utils/costVisibility');
const { buildDiscountReport } = require('../utils/discountPolicy');
const { roundMoney } = require('../utils/salePricing');
const { toCsv } = require('../utils/csv');
const { parseExportRange, zoneClock, inRange } = require('../utils/exportRange');

// Keeps the file under the 6 MB Lambda response limit.
const MAX_EXPORT_ROWS = 20000;

const canReport = (user) => isAdminUser(user) || canViewReports(user);
const canReadDirectory = (user) => userHasAnyPermission(user?.permissions, [
  PERMISSIONS.REPORTS_VIEW,
  PERMISSIONS.USERS_VIEW,
  PERMISSIONS.USERS_MANAGE,
  PERMISSIONS.PLATFORM_MANAGE,
]);
const canReadStock = (user) => canReport(user) || userHasAnyPermission(user?.permissions, [
  PERMISSIONS.INVENTORY_VIEW,
  PERMISSIONS.INVENTORY_MANAGE,
]);

const loadAll = (repository, tenantId) => repository.queryByTenant(tenantId, { allPages: true });
const byId = (rows) => new Map(rows.map((row) => [String(row.id), row]));
const money = (value) => (value == null || value === '' ? '' : roundMoney(value));
const newestFirst = (field) => (a, b) => String(b[field] || '').localeCompare(String(a[field] || ''));
const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
const isReturn = (sale) => Boolean(sale.is_return || sale.return_flag);
const createdAt = (row) => row.created_at || row.createdAt;

/** A column is `[header, value]`, plus `'cost'` or `'profit'` when only some roles may see it. */
const column = (header, value, restricted = null) => ({ header, value, restricted });

/** Returns made before returns wrote their own sale rows. The sales report shows them too. */
function legacyReturnRows(sales, returns) {
  const booked = new Set(sales.map((sale) => sale.return_number).filter(Boolean).map(String));
  return returns
    .filter((entry) => !booked.has(String(entry.return_number)))
    .flatMap((entry) => (entry.lines || []).map((line) => ({
      order_number: entry.order_number,
      sale_date: createdAt(entry),
      item_id: line.item_id,
      item_name: line.item_name,
      quantity: line.qty,
      returned_qty: line.qty,
      price: line.unit_price,
      total: (entry.return_type || 'cash') === 'cash' ? -(Number(line.line_total) || 0) : 0,
      teller_name: entry.teller_name,
      is_return: true,
      return_type: entry.return_type || 'cash',
    })));
}

const DATASETS = {
  sales: {
    canAccess: canReport,
    range: 'required',
    columns: [
      column('Date', (row) => row.date),
      column('Order', (row) => row.order_number),
      column('Type', (row) => (isReturn(row) ? 'Return' : 'Sale')),
      column('Return type', (row) => row.return_type),
      column('Payment', (row) => row.payment_type),
      column('Item', (row) => row.item_name),
      column('Category', (row) => row.category),
      column('Quantity', (row) => row.quantity),
      column('Returned', (row) => row.returned_qty || 0),
      column('Unit price', (row) => money(row.price)),
      column('Shipping', (row) => money(row.shipping_share)),
      column('Discount', (row) => money(row.discount_share)),
      column('Tax', (row) => money(row.tax_amount)),
      column('Total', (row) => money(row.total)),
      column('Unit cost', (row) => (isReturn(row) ? '' : money(row.buying_price)), 'cost'),
      column('Profit', (row) => money(row.profit), 'profit'),
      column('Customer', (row) => row.customer_name),
      column('Teller', (row) => row.teller_name),
    ],
    async rows({ tenantId, range, clock }) {
      const [sales, returns, products, categories] = await Promise.all([
        loadAll(getOrderRepository(), tenantId),
        loadAll(returnRepository, tenantId),
        loadAll(getProductRepository(), tenantId),
        loadAll(getCategoryRepository(), tenantId),
      ]);
      const productById = byId(products);
      const categoryById = byId(categories);
      const categoryOf = (sale) => {
        const own = sale.category_name || sale.category;
        if (own) return own;
        const product = productById.get(String(sale.item_id));
        return categoryById.get(String(product?.category_id))?.name || product?.category || '';
      };
      return [...sales, ...legacyReturnRows(sales, returns)]
        .filter((sale) => inRange(clock.day(sale.sale_date), range))
        .sort(newestFirst('sale_date'))
        .map((sale) => ({ ...sale, date: clock.dateTime(sale.sale_date), category: categoryOf(sale) }));
    },
  },

  discounts: {
    canAccess: canReport,
    range: 'required',
    columns: [
      column('Date', (row) => row.date),
      column('Order', (row) => row.orderNumber),
      column('Teller', (row) => row.tellerName),
      column('Payment', (row) => row.paymentType),
      column('Items total', (row) => money(row.itemsTotal)),
      column('Discount', (row) => money(row.discountAmount)),
      column('Discount %', (row) => money(row.effectivePercent)),
      column('Bill total', (row) => money(row.grandTotal)),
      column('Reason', (row) => row.reason),
      column('Approved by', (row) => row.approverName),
    ],
    async rows({ tenantId, range, clock }) {
      const sales = await loadAll(getOrderRepository(), tenantId);
      const report = buildDiscountReport(sales.filter((sale) => inRange(clock.day(sale.sale_date), range)));
      return report.orders.map((order) => ({ ...order, date: clock.dateTime(order.saleDate) }));
    },
  },

  refunds: {
    canAccess: canReport,
    range: 'required',
    columns: [
      column('Date', (row) => row.date),
      column('Return', (row) => row.return_number),
      column('Order', (row) => row.order_number),
      column('Teller', (row) => row.teller_name),
      column('Type', (row) => row.return_type || 'cash'),
      column('Items', (row) => (row.lines || []).map((line) => `${line.qty} x ${line.item_name}`).join(', ')),
      column('Cash refunded', (row) => money(row.refund_cash)),
      column('Return value', (row) => money(row.refund_value)),
      column('Tax in return', (row) => money(row.refund_tax)),
      column('Reason', (row) => row.reason),
      column('Approved by', (row) => row.approver_name),
      column('Warranty months', (row) => row.warranty_months),
      column('Sales receipt ID', (row) => row.sales_receipt_id),
    ],
    async rows({ tenantId, range, clock }) {
      const returns = await loadAll(returnRepository, tenantId);
      return returns
        .filter((entry) => inRange(clock.day(createdAt(entry)), range))
        .sort(newestFirst('created_at'))
        .map((entry) => ({ ...entry, date: clock.dateTime(createdAt(entry)) }));
    },
  },

  expenses: {
    canAccess: canReport,
    range: 'required',
    columns: [
      column('Date', (row) => row.expense_date),
      column('Category', (row) => row.categoryName),
      column('Amount', (row) => money(row.amount)),
      column('Note', (row) => row.note),
      column('Recorded by', (row) => row.recorded_by_name),
    ],
    async rows({ tenantId, range }) {
      const [expenses, categories] = await Promise.all([
        loadAll(getExpenseRepository(), tenantId),
        getExpenseCategoryRepository().getAll(tenantId),
      ]);
      const categoryById = byId(categories);
      return expenses
        .filter((expense) => inRange(String(expense.expense_date || '').slice(0, 10), range))
        .sort(newestFirst('expense_date'))
        .map((expense) => ({
          ...expense,
          categoryName: categoryById.get(String(expense.category))?.name || expense.category,
        }));
    },
  },

  // Stock is what is on the shelf now, so it has no date range.
  stock: {
    canAccess: canReadStock,
    module: 'inventory',
    range: 'none',
    columns: [
      column('Name', (row) => row.name),
      column('Category', (row) => row.categoryName),
      column('Barcode', (row) => row.barcode),
      column('Quantity', (row) => Number(row.quantity) || 0),
      column('Return stock', (row) => Number(row.return_quantity) || 0),
      column('Selling price', (row) => money(row.selling_price ?? row.price)),
      column('Buying price', (row) => money(row.buying_price), 'cost'),
      column('Stock cost', (row) => money((Number(row.buying_price) || 0) * (Number(row.quantity) || 0)), 'cost'),
    ],
    async rows({ tenantId }) {
      const [products, categories] = await Promise.all([
        loadAll(getProductRepository(), tenantId),
        loadAll(getCategoryRepository(), tenantId),
      ]);
      const categoryById = byId(categories);
      return products.sort(byName).map((product) => ({
        ...product,
        categoryName: categoryById.get(String(product.category_id))?.name || product.category,
      }));
    },
  },

  // Without a range this is the whole directory; with one, customers added in that period.
  customers: {
    canAccess: canReadDirectory,
    range: 'optional',
    columns: [
      column('Name', (row) => row.name),
      column('Phone', (row) => row.phone),
      column('Email', (row) => row.email),
      column('Address', (row) => row.address),
      column('ID number', (row) => row.id_card_no),
      column('Added', (row) => row.date),
    ],
    async rows({ tenantId, range, clock }) {
      const customers = await loadAll(getCustomerRepository(), tenantId);
      return customers
        .filter((customer) => inRange(clock.day(createdAt(customer)), range))
        .sort(byName)
        .map((customer) => ({ ...customer, date: clock.day(createdAt(customer)) }));
    },
  },

  // Plans opened in the range, with where each one stands today.
  installments: {
    canAccess: canReadDirectory,
    module: 'installments',
    range: 'required',
    columns: [
      column('Date', (row) => row.date),
      column('Order', (row) => row.order_number),
      column('Customer', (row) => row.customer_name),
      column('Phone', (row) => row.customer_phone),
      column('ID number', (row) => row.customer_id_card),
      column('Status', (row) => row.status),
      column('Total', (row) => money(row.total_amount)),
      column('Down payment', (row) => money(row.down_payment)),
      column('Interest %', (row) => money(row.interest_rate)),
      column('Interest', (row) => money(row.interest_amount)),
      column('Financed with interest', (row) => money(row.total_with_interest)),
      column('Months', (row) => Number(row.installment_months) || ''),
      column('Monthly payment', (row) => money(row.monthly_payment)),
      column('Paid', (row) => money(row.paid_amount)),
      column('Outstanding', (row) => money(row.outstanding)),
      column('Next due', (row) => row.nextDue),
      column('Overdue installments', (row) => row.overdueCount),
      column('Overdue amount', (row) => money(row.overdueAmount)),
    ],
    async rows({ tenantId, range, clock }) {
      const [plans, payments, customers] = await Promise.all([
        loadAll(getInstallmentPlanRepository(), tenantId),
        loadAll(getInstallmentPaymentRepository(), tenantId),
        loadAll(getCustomerRepository(), tenantId),
      ]);
      const customerById = byId(customers);
      const today = clock.day(new Date());
      const open = new Map();
      payments
        .filter((payment) => payment.status === 'pending')
        .forEach((payment) => {
          const key = String(payment.installment_plan_id);
          if (!open.has(key)) open.set(key, []);
          open.get(key).push(payment);
        });
      const owed = (rows) => rows.reduce(
        (sum, payment) => sum + Math.max(0, (Number(payment.amount_due) || 0) - (Number(payment.amount_paid) || 0)),
        0
      );

      return plans
        .filter((plan) => inRange(clock.day(createdAt(plan)), range))
        .sort(newestFirst('created_at'))
        .map((plan) => {
          const member = customerById.get(String(plan.customer_id));
          const pending = open.get(String(plan.id)) || [];
          const overdue = pending.filter((payment) => payment.due_date < today);
          return {
            ...plan,
            date: clock.dateTime(createdAt(plan)),
            customer_name: plan.customer_name || member?.name,
            customer_phone: plan.customer_phone || member?.phone,
            customer_id_card: plan.customer_id_card || member?.id_card_no,
            outstanding: owed(pending),
            nextDue: pending.map((payment) => payment.due_date).sort()[0] || '',
            overdueCount: overdue.length,
            overdueAmount: owed(overdue),
          };
        });
    },
  },
};

const getDataset = (type) => (Object.hasOwn(DATASETS, type) ? DATASETS[type] : null);

/** Builds `{ filename, csv }`. Access to the dataset itself is checked by the route. */
async function buildExport(type, { tenantId, user, query = {} }) {
  const dataset = getDataset(type);
  const range = dataset.range === 'none'
    ? null
    : parseExportRange(query, { required: dataset.range === 'required' });
  const clock = zoneClock(query.tz);

  const rows = await dataset.rows({ tenantId, range, clock });
  if (rows.length > MAX_EXPORT_ROWS) {
    throw Object.assign(
      new Error(`Too many rows to export (${rows.length}). Choose a shorter date range.`),
      { status: 400 }
    );
  }

  const allowed = { cost: canSeeCost(user), profit: canSeeProfit(user) };
  const columns = dataset.columns.filter((col) => !col.restricted || allowed[col.restricted]);
  const period = range ? `${range.from}_${range.to}` : clock.day(new Date());

  return {
    filename: `${type}_${period}.csv`,
    csv: toCsv(
      columns.map((col) => col.header),
      rows.map((row) => columns.map((col) => col.value(row)))
    ),
  };
}

module.exports = { MAX_EXPORT_ROWS, getDataset, buildExport };
