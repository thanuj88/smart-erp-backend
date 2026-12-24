const crypto = require('crypto');

const HEADER = 'x-origin-verify';

function matches(sent, expected) {
  const a = Buffer.from(String(sent || ''));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Behind CloudFront, the API Gateway URL is still reachable on the internet. CloudFront adds a
 * secret header to every request it forwards; anything without it skipped the WAF and is refused.
 * Off when ORIGIN_VERIFY_SECRET is unset (local development).
 */
function originVerify(env = process.env) {
  const expected = String(env.ORIGIN_VERIFY_SECRET || '');
  return (req, res, next) => {
    if (!expected) return next();
    if (matches(req.headers[HEADER], expected)) return next();
    return res.status(403).json({ error: 'Forbidden' });
  };
}

module.exports = { originVerify, ORIGIN_VERIFY_HEADER: HEADER };
