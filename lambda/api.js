/**
 * AWS Lambda entry point for the API (API Gateway HTTP API, payload format 2.0).
 * Secrets are loaded before server.js is required, because it validates them at load time.
 */
const serverless = require('serverless-http');
const { loadParameters } = require('./parameters');

let ready = null;

/**
 * A CloudFront viewer-request function sets X-Viewer-IP to the client address, overwriting any
 * value the client sent. It replaces X-Forwarded-For, letting TRUST_PROXY=1 resolve req.ip to the
 * viewer for audit logs and rate limits. Requests that skip CloudFront are refused by originVerify.
 */
function viewerIp(value) {
  const raw = String(value || '').trim();
  return /^[0-9a-fA-F:.]+$/.test(raw) ? raw : null;
}

async function build() {
  await loadParameters();
  const app = require('../server');
  return serverless(app, {
    binary: ['image/*'],
    request(req) {
      const viewer = viewerIp(req.headers['x-viewer-ip']);
      if (viewer) req.headers['x-forwarded-for'] = viewer;
    },
  });
}

exports.handler = async (event, context) => {
  if (!ready) {
    ready = build().catch((err) => {
      ready = null;
      throw err;
    });
  }
  const handle = await ready;
  return handle(event, context);
};

exports.viewerIp = viewerIp;
