const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  priceBill,
  taxOnAmount,
  returnedLineTax,
  saleChargeFields,
  roundMoney,
} = require('../utils/salePricing');

const rice = {
  id: 'rice',
  name: 'Rice',
  selling_price: 10,
  buying_price: 6,
  category_id: 'dry',
};

function bill(lines, charges = {}) {
  return priceBill(lines, [], charges);
}

test('tax mode none leaves the bill unchanged even when a rate is saved', () => {
  const priced = bill(
    [{ itemId: 'rice', quantity: 2, item: rice }],
    { taxMode: 'none', taxRate: 15 }
  );
  assert.equal(priced.taxAmount, 0);
  assert.equal(priced.grandTotal, 20);
  assert.equal(priced.lines[0].taxAmount, 0);
  assert.equal(priced.lines[0].total, 20);
  assert.equal(priced.lines[0].profit, 8);
});

test('exclusive tax is added after discount and stored on each line', () => {
  const priced = bill(
    [
      { itemId: 'rice', quantity: 1, item: rice },
      { itemId: 'tea', quantity: 1, item: { ...rice, id: 'tea', selling_price: 5, buying_price: 2 } },
    ],
    { discount: 1.5, taxMode: 'exclusive', taxRate: 10 }
  );
  assert.equal(priced.itemsTotal, 15);
  assert.equal(priced.discountAmount, 1.5);
  assert.equal(priced.netTotal, 13.5);
  assert.equal(priced.taxAmount, 1.35);
  assert.equal(priced.grandTotal, 14.85);
  const lineTax = priced.lines.reduce((sum, line) => sum + line.taxAmount, 0);
  const lineTotal = priced.lines.reduce((sum, line) => sum + line.total, 0);
  assert.equal(roundMoney(lineTax), 1.35);
  assert.equal(roundMoney(lineTotal), 14.85);
  assert.equal(priced.lines[0].net, 9);
  assert.equal(priced.lines[0].profit, 3);
});

test('inclusive tax is extracted from the charged total and kept out of profit', () => {
  const priced = bill(
    [{ itemId: 'rice', quantity: 1, item: { ...rice, selling_price: 11, buying_price: 6 } }],
    { taxMode: 'inclusive', taxRate: 10 }
  );
  assert.equal(priced.grandTotal, 11);
  assert.equal(priced.taxAmount, 1);
  assert.equal(priced.netTotal, 11);
  assert.equal(priced.lines[0].taxAmount, 1);
  assert.equal(priced.lines[0].total, 11);
  assert.equal(priced.lines[0].profit, 4);
});

test('line tax sums to the bill tax to the cent', () => {
  const priced = bill(
    [
      { itemId: 'a', quantity: 1, item: { ...rice, id: 'a', selling_price: 0.1, buying_price: 0 } },
      { itemId: 'b', quantity: 1, item: { ...rice, id: 'b', selling_price: 0.1, buying_price: 0 } },
      { itemId: 'c', quantity: 1, item: { ...rice, id: 'c', selling_price: 0.1, buying_price: 0 } },
    ],
    { taxMode: 'exclusive', taxRate: 10 }
  );
  assert.equal(priced.netTotal, 0.3);
  assert.equal(priced.taxAmount, 0.03);
  assert.equal(
    roundMoney(priced.lines.reduce((sum, line) => sum + line.taxAmount, 0)),
    priced.taxAmount
  );
  assert.equal(
    roundMoney(priced.lines.reduce((sum, line) => sum + line.total, 0)),
    priced.grandTotal
  );
});

test('session service lines are taxed with the rest of the bill', () => {
  const priced = bill(
    [
      {
        lineType: 'service',
        quantity: 1,
        item: { name: '1 hour', selling_price: 20, buying_price: 0 },
      },
      { itemId: 'rice', quantity: 1, item: rice },
    ],
    { taxMode: 'exclusive', taxRate: 8 }
  );
  assert.equal(priced.netTotal, 30);
  assert.equal(priced.taxAmount, 2.4);
  assert.equal(priced.grandTotal, 32.4);
});

test('saleChargeFields stores tax_rate and tax_amount on the sale line', () => {
  const priced = bill(
    [{ itemId: 'rice', quantity: 1, item: rice }],
    { taxMode: 'exclusive', taxRate: 10 }
  );
  const fields = saleChargeFields(priced.lines[0], priced);
  assert.equal(fields.tax_rate, 10);
  assert.equal(fields.tax_amount, 1);
  assert.equal(fields.tax_mode, 'exclusive');
  assert.equal(fields.total, 11);
  assert.equal(fields.profit, 4);
});

test('returned tax uses leftover cents on the last units', () => {
  const sale = { quantity: 3, returned_qty: 0, tax_amount: 0.1 };
  assert.equal(returnedLineTax(sale, 1), 0.03);
  assert.equal(returnedLineTax({ ...sale, returned_qty: 1 }, 1), 0.04);
  assert.equal(returnedLineTax({ ...sale, returned_qty: 2 }, 1), 0.03);
  assert.equal(
    roundMoney(
      returnedLineTax(sale, 1) +
        returnedLineTax({ ...sale, returned_qty: 1 }, 1) +
        returnedLineTax({ ...sale, returned_qty: 2 }, 1)
    ),
    0.1
  );
});

test('inclusive and exclusive formulas stay on cents', () => {
  assert.equal(taxOnAmount(13.5, 10, 'exclusive'), 1.35);
  assert.equal(taxOnAmount(11, 10, 'inclusive'), 1);
  assert.equal(taxOnAmount(20, 15, 'none'), 0);
});
