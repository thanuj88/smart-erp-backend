const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { originVerify } = require('../middleware/originVerify');
const { loadParameters } = require('../lambda/parameters');
const { viewerIp } = require('../lambda/api');
const mailer = require('../services/mailer');

async function call(app, headers = {}) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/ping`, { headers });
    return res.status;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function appWith(env) {
  const app = express();
  app.use(originVerify(env));
  app.get('/ping', (req, res) => res.json({ ok: true }));
  return app;
}

test('without ORIGIN_VERIFY_SECRET every request passes (local development)', async () => {
  assert.equal(await call(appWith({})), 200);
});

test('with ORIGIN_VERIFY_SECRET only requests carrying the CloudFront header pass', async () => {
  const env = { ORIGIN_VERIFY_SECRET: 's3cr3t-value-from-cloudfront' };
  assert.equal(await call(appWith(env)), 403);
  assert.equal(await call(appWith(env), { 'x-origin-verify': 'wrong' }), 403);
  assert.equal(await call(appWith(env), { 'x-origin-verify': 's3cr3t-value-from-cloudfront' }), 200);
});

test('viewerIp accepts IPv4 and IPv6 addresses and nothing else', () => {
  assert.equal(viewerIp('198.51.100.10'), '198.51.100.10');
  assert.equal(viewerIp('2001:db8::1'), '2001:db8::1');
  assert.equal(viewerIp('1.2.3.4, 5.6.7.8'), null);
  assert.equal(viewerIp('evil<script>'), null);
  assert.equal(viewerIp(''), null);
  assert.equal(viewerIp(undefined), null);
});

test('loadParameters copies Parameter Store values into env without overriding existing ones', async () => {
  const pages = [
    {
      Parameters: [
        { Name: '/posbright/prod/JWT_SECRET', Value: 'from-ssm' },
        { Name: '/posbright/prod/NODE_ENV', Value: 'should-not-win' },
      ],
      NextToken: 'next',
    },
    { Parameters: [{ Name: '/posbright/prod/lowercase', Value: 'ignored' }] },
  ];
  const requests = [];
  const client = {
    async send(command) {
      requests.push(command.input);
      return pages.shift();
    },
  };
  const env = { SSM_PARAMETER_PATH: '/posbright/prod', NODE_ENV: 'production' };

  const loaded = await loadParameters(env, client);

  assert.equal(loaded, 1);
  assert.equal(env.JWT_SECRET, 'from-ssm');
  assert.equal(env.NODE_ENV, 'production');
  assert.equal(env.lowercase, undefined);
  assert.equal(requests[0].Path, '/posbright/prod/');
  assert.equal(requests[0].WithDecryption, true);
  assert.equal(requests[1].NextToken, 'next');
});

test('loadParameters does nothing when SSM_PARAMETER_PATH is unset', async () => {
  assert.equal(await loadParameters({}, { send: () => assert.fail('no call expected') }), 0);
});

test('MAIL_TRANSPORT=ses counts as configured email without SMTP settings', () => {
  assert.equal(mailer.isConfigured({}), false);
  assert.equal(mailer.isConfigured({ MAIL_TRANSPORT: 'ses' }), true);
  assert.equal(mailer.isConfigured({ SMTP_HOST: 'smtp.example.com' }), true);
});
