const { test } = require('node:test');
const assert = require('node:assert/strict');
const authConfig = require('../config/auth');
const { verifyCaptcha } = require('../utils/captcha');

test('v3 tokens below the score threshold are rejected', async (t) => {
  const savedSkip = authConfig.skipCaptcha;
  const savedSecret = process.env.RECAPTCHA_SECRET;
  const savedScore = process.env.RECAPTCHA_MIN_SCORE;
  const realFetch = global.fetch;
  t.after(() => {
    authConfig.skipCaptcha = savedSkip;
    if (savedSecret === undefined) delete process.env.RECAPTCHA_SECRET;
    else process.env.RECAPTCHA_SECRET = savedSecret;
    if (savedScore === undefined) delete process.env.RECAPTCHA_MIN_SCORE;
    else process.env.RECAPTCHA_MIN_SCORE = savedScore;
    global.fetch = realFetch;
  });

  authConfig.skipCaptcha = false;
  process.env.RECAPTCHA_SECRET = 'secret';
  delete process.env.RECAPTCHA_MIN_SCORE;

  global.fetch = async () => ({ json: async () => ({ success: true, score: 0.2 }) });
  assert.equal(await verifyCaptcha('low'), false);

  global.fetch = async () => ({ json: async () => ({ success: true, score: 0.9 }) });
  assert.equal(await verifyCaptcha('high'), true);

  global.fetch = async () => ({ json: async () => ({ success: true }) });
  assert.equal(await verifyCaptcha('v2-success'), true);
});
