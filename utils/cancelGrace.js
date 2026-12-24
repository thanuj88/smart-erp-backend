const DEFAULT_CANCEL_GRACE_MINUTES = 10;
const MAX_CANCEL_GRACE_MINUTES = 24 * 60;

function normalizeCancelGraceMinutes(value) {
  if (value == null || value === '') return DEFAULT_CANCEL_GRACE_MINUTES;
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_CANCEL_GRACE_MINUTES;
  return Math.min(MAX_CANCEL_GRACE_MINUTES, Math.max(0, Math.round(number)));
}

function sessionStartedAt(booking) {
  return booking?.checked_in_at || booking?.starts_at || null;
}

function elapsedPlayMs(booking, now = new Date()) {
  const started = Date.parse(sessionStartedAt(booking));
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, now.getTime() - started);
}

/** Playing sessions cancelled before the grace window ends are free. At or after it, the full amount is due. */
function cancelChargeRequired(booking, graceMinutes, now = new Date()) {
  if (!booking || booking.status !== 'checked_in') return false;
  const graceMs = normalizeCancelGraceMinutes(graceMinutes) * 60 * 1000;
  return elapsedPlayMs(booking, now) >= graceMs;
}

module.exports = {
  DEFAULT_CANCEL_GRACE_MINUTES,
  MAX_CANCEL_GRACE_MINUTES,
  normalizeCancelGraceMinutes,
  sessionStartedAt,
  elapsedPlayMs,
  cancelChargeRequired,
};
