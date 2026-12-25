/**
 * Load backend/.env, then recover from a polluted NODE_ENV.
 *
 * dotenv does not override variables already set in the process. Cursor and
 * other parent apps can inherit a stale Windows value such as a URL. That is
 * not a real Node environment, so a local .env NODE_ENV should win.
 */
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

const KNOWN_NODE_ENVS = new Set(['development', 'test', 'production', 'staging']);
const ENV_PATH = path.join(__dirname, '..', '.env');

function loadEnv(envPath = ENV_PATH) {
  dotenv.config({ path: envPath });

  if (KNOWN_NODE_ENVS.has(process.env.NODE_ENV) || !fs.existsSync(envPath)) {
    return;
  }

  const parsed = dotenv.parse(fs.readFileSync(envPath));
  if (KNOWN_NODE_ENVS.has(parsed.NODE_ENV)) {
    process.env.NODE_ENV = parsed.NODE_ENV;
  }
}

module.exports = { loadEnv, KNOWN_NODE_ENVS };
