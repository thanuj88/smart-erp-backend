const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  applyPackageRates,
  bestPackagePromotion,
  priceBill,
} = require('../utils/salePricing');
const { priceSession } = require('../utils/sessionPricing');

const playPackage = {
  package_id: 'pkg-hour',
  base_price: 10,
  extension_price: 4,
  price_per_extra_person: 3,
};

test('an all-scope promotion discounts every package rate', () => {
  const rates = applyPackageRates(playPackage, [
    { id: 'sale', percent: 10, applies_to: 'all', package_ids: [] },
  ]);
  assert.equal(rates.basePrice, 9);
  assert.equal(rates.extensionPrice, 3.6);
  assert.equal(rates.pricePerExtraPerson, 2.7);
  assert.equal(rates.promotion.id, 'sale');
});

test('a selected-package promotion ignores other packages', () => {
  const promo = {
    id: 'pkg-sale',
    percent: 20,
    applies_to: 'packages',
    package_ids: ['pkg-hour'],
  };
  assert.equal(bestPackagePromotion('pkg-hour', [promo]).id, 'pkg-sale');
  assert.equal(bestPackagePromotion('pkg-party', [promo]), null);
});

test('item and category promotions do not match a package', () => {
  assert.equal(
    bestPackagePromotion('pkg-hour', [
      { id: 'items', percent: 50, applies_to: 'items', item_ids: ['pkg-hour'] },
      { id: 'cats', percent: 50, applies_to: 'categories', category_ids: ['pkg-hour'] },
    ]),
    null
  );
});

test('a discounted package still prices overtime from the reduced extension rate', () => {
  const rates = applyPackageRates(playPackage, [
    { id: 'sale', percent: 10, applies_to: 'packages', package_ids: ['pkg-hour'] },
  ]);
  const priced = priceSession({
    basePrice: rates.basePrice,
    extensionPrice: rates.extensionPrice,
    extensionMinutes: 30,
    graceMinutes: 5,
    plannedEndsAt: '2026-12-13T15:00:00Z',
    checkedOutAt: '2026-12-13T15:06:00Z',
  });
  assert.equal(priced.charge, 12.6);
});

test('session bill lines keep the already discounted package charge', () => {
  const bill = priceBill(
    [
      {
        lineType: 'service',
        quantity: 1,
        item: { name: '1 hour', selling_price: 9, buying_price: 0 },
      },
    ],
    [{ id: 'sale', percent: 10, applies_to: 'all' }],
    {}
  );
  assert.equal(bill.grandTotal, 9);
});
