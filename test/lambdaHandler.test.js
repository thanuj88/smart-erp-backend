const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.DB_AUTO_INIT = 'false';
process.env.ORIGIN_VERIFY_SECRET = 'cloudfront-shared-secret-for-tests';
delete process.env.SSM_PARAMETER_PATH;

const { handler } = require('../lambda/api');

function httpApiEvent(path, headers = {}) {
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: path,
    rawQueryString: '',
    headers: { host: 'abc.execute-api.ap-south-1.amazonaws.com', ...headers },
    requestContext: {
      http: { method: 'GET', path, protocol: 'HTTP/1.1', sourceIp: '130.176.0.1', userAgent: 'test' },
      requestId: 'req-1',
      stage: '$default',
    },
    isBase64Encoded: false,
  };
}

test('an API Gateway HTTP API event reaches Express through the Lambda handler', async () => {
  const res = await handler(
    httpApiEvent('/api/health', { 'x-origin-verify': 'cloudfront-shared-secret-for-tests' }),
    {}
  );
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).status, 'ok');
});

test('a request that bypassed CloudFront is refused by the handler', async () => {
  const res = await handler(httpApiEvent('/api/health'), {});
  assert.equal(res.statusCode, 403);
});
