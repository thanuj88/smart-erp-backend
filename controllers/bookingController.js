const bookingService = require('../services/bookingService');
const { resolveTenantId } = require('../utils/tenant');
const activityLog = require('../services/activityLogService');

function fail(res, error) {
  const status = error.status || 500;
  if (status >= 500) console.error('Booking error:', error);
  return res.status(status).json({
    error: error.message || 'Server error',
    ...(error.booking ? { booking: error.booking } : {}),
    ...(error.available !== undefined ? { available: error.available } : {}),
    ...(error.code ? { code: error.code } : {}),
    ...(error.charge !== undefined ? { charge: error.charge } : {}),
  });
}

function queryDate(value, label) {
  if (value == null || value === '') return null;
  const text = String(value);
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw Object.assign(new Error(`${label} must be YYYY-MM-DD`), { status: 400 });
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw Object.assign(new Error(`${label} must be YYYY-MM-DD`), { status: 400 });
  }
  return text;
}

exports.list = async (req, res) => {
  try {
    const date = queryDate(req.query.date, 'date');
    const from = queryDate(req.query.from, 'from');
    const to = queryDate(req.query.to, 'to');
    if ((from && !to) || (!from && to)) {
      throw Object.assign(new Error('from and to must be sent together'), { status: 400 });
    }
    if (from && to && from > to) {
      throw Object.assign(new Error('from must be on or before to'), { status: 400 });
    }
    res.json(await bookingService.listBookings(resolveTenantId(req), date, new Date(), { from, to }));
  } catch (error) {
    fail(res, error);
  }
};

exports.getOne = async (req, res) => {
  try {
    const booking = await bookingService.getBooking(resolveTenantId(req), req.params.id);
    if (!booking) return res.status(404).json({ error: 'Booking not found' });
    res.json(booking);
  } catch (error) {
    fail(res, error);
  }
};

exports.create = async (req, res) => {
  try {
    const booking = await bookingService.createBooking(resolveTenantId(req), req.body, new Date(), req.user);
    res.status(201).json(booking);
  } catch (error) {
    fail(res, error);
  }
};

exports.update = async (req, res) => {
  try {
    res.json(await bookingService.updateBooking(resolveTenantId(req), req.params.id, req.body));
  } catch (error) {
    fail(res, error);
  }
};

exports.payBalance = async (req, res) => {
  try {
    res.json(await bookingService.payBookingBalance(resolveTenantId(req), req.user, req.params.id, req.body));
  } catch (error) {
    fail(res, error);
  }
};

exports.payAdvance = async (req, res) => {
  try {
    res.json(
      await bookingService.payBookingAdvance(resolveTenantId(req), req.user, req.params.id, req.body)
    );
  } catch (error) {
    fail(res, error);
  }
};

exports.checkIn = async (req, res) => {
  try {
    res.json(await bookingService.checkIn(resolveTenantId(req), req.params.id, req.body));
  } catch (error) {
    fail(res, error);
  }
};

exports.saveAddOns = async (req, res) => {
  try {
    res.json(await bookingService.saveAddOns(resolveTenantId(req), req.params.id, req.body));
  } catch (error) {
    fail(res, error);
  }
};

exports.extend = async (req, res) => {
  try {
    res.json(await bookingService.extendBooking(resolveTenantId(req), req.params.id));
  } catch (error) {
    fail(res, error);
  }
};

exports.removeExtension = async (req, res) => {
  try {
    res.json(
      await bookingService.removeAutoExtension(
        resolveTenantId(req),
        req.user,
        req.params.id,
        req.body.managerPin
      )
    );
  } catch (error) {
    fail(res, error);
  }
};

exports.checkout = async (req, res) => {
  try {
    const result = await bookingService.checkout(resolveTenantId(req), req.user, req.params.id, req.body);
    if (!result.replayed) {
      await activityLog.record(req, {
        action: activityLog.ACTIONS.ORDER_CREATED,
        targetId: result.order_number,
        targetLabel: result.order_number,
        detail: 'session',
      });
    }
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    fail(res, error);
  }
};

exports.cancel = async (req, res) => {
  try {
    const result = await bookingService.cancelBooking(resolveTenantId(req), req.params.id, {
      ...req.body,
      user: req.user,
    });
    if (result.order_number && !result.replayed) {
      await activityLog.record(req, {
        action: activityLog.ACTIONS.ORDER_CREATED,
        targetId: result.order_number,
        targetLabel: result.order_number,
        detail: 'session-cancel',
      });
    }
    res.status(result.order_number && !result.replayed ? 201 : 200).json(result);
  } catch (error) {
    fail(res, error);
  }
};

exports.noShow = async (req, res) => {
  try {
    res.json(await bookingService.markNoShow(resolveTenantId(req), req.params.id));
  } catch (error) {
    fail(res, error);
  }
};
