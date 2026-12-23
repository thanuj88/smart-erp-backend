/** Walk-in tags are one uppercase letter and two digits, such as A42. */
const HOLD_MS = 4 * 60 * 60 * 1000;
const CODE_PATTERN = /^[A-Z]\d{2}$/;

function holdUntil(now = new Date()) {
  return new Date(now.getTime() + HOLD_MS).toISOString();
}

function randomCheckinCode(random = Math.random) {
  const letter = String.fromCharCode(65 + Math.floor(random() * 26));
  const digits = String(Math.floor(random() * 100)).padStart(2, '0');
  return `${letter}${digits}`;
}

function allCheckinCodes() {
  const codes = [];
  for (let letter = 0; letter < 26; letter += 1) {
    for (let number = 0; number < 100; number += 1) {
      codes.push(`${String.fromCharCode(65 + letter)}${String(number).padStart(2, '0')}`);
    }
  }
  return codes;
}

function isHeld(row, nowIso) {
  return Boolean(row?.available_at && String(row.available_at) > String(nowIso));
}

module.exports = {
  HOLD_MS,
  CODE_PATTERN,
  holdUntil,
  randomCheckinCode,
  allCheckinCodes,
  isHeld,
};
