/**
 * Session charge for a booking shop. Copied to the web and mobile clients.
 *
 * charge = base_price
 *        + extra_people × extra-person rate
 *        + manual extensions × extension_price
 *        + overtime_blocks × extension_price
 *
 * extra-person rate is price_per_extra_person when that is above zero.
 * Otherwise each extra person is charged base_price / included_people,
 * so a $10 package for 1 person costs $20 for 2 people.
 *
 * overtime_minutes = max(0, checked_out_at − planned_end − grace_minutes)
 * overtime_blocks  = ceil(overtime_minutes / extension_minutes)
 *
 * planned_end already includes manual extensions. Leaving early still pays the base price.
 */

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function extraPersonRate(basePrice, includedPeople, pricePerExtraPerson) {
  const setRate = roundMoney(pricePerExtraPerson);
  if (setRate > 0) return setRate;
  const included = Math.max(1, Math.floor(Number(includedPeople) || 1));
  return roundMoney((Number(basePrice) || 0) / included);
}

function instantMs(value) {
  if (value == null || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function priceSession({
  basePrice = 0,
  people = 1,
  includedPeople = 1,
  pricePerExtraPerson = 0,
  extensionPrice = 0,
  extensionMinutes = 30,
  graceMinutes = 0,
  plannedEndsAt,
  checkedOutAt,
  manualExtensions = 0,
} = {}) {
  const base = roundMoney(basePrice);
  const extraRate = extraPersonRate(base, includedPeople, pricePerExtraPerson);
  const blockPrice = roundMoney(extensionPrice);
  const extraPeople = Math.max(0, Math.floor(Number(people) || 0) - Math.floor(Number(includedPeople) || 0));
  const manual = Math.max(0, Math.floor(Number(manualExtensions) || 0));
  const blockMinutes = Number(extensionMinutes) || 0;
  const grace = Math.max(0, Number(graceMinutes) || 0);

  const plannedMs = instantMs(plannedEndsAt);
  const checkoutMs = instantMs(checkedOutAt);
  let overtimeMinutes = 0;
  if (plannedMs != null && checkoutMs != null) {
    const overtimeMs = checkoutMs - plannedMs - grace * 60 * 1000;
    overtimeMinutes = Math.max(0, overtimeMs / 60000);
  }
  const overtimeBlocks =
    blockMinutes > 0 && overtimeMinutes > 0 ? Math.ceil(overtimeMinutes / blockMinutes - 1e-9) : 0;

  const extraPeopleAmount = roundMoney(extraPeople * extraRate);
  const manualAmount = roundMoney(manual * blockPrice);
  const overtimeAmount = roundMoney(overtimeBlocks * blockPrice);
  const charge = roundMoney(base + extraPeopleAmount + manualAmount + overtimeAmount);

  return {
    charge,
    basePrice: base,
    extraPeople,
    extraPeopleAmount,
    manualExtensions: manual,
    manualAmount,
    overtimeMinutes,
    overtimeBlocks,
    overtimeAmount,
    extensionPrice: blockPrice,
  };
}

module.exports = { roundMoney, priceSession, extraPersonRate };
