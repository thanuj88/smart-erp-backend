const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const backendRoot = path.join(__dirname, '..');

function readLoadedNodeEnv(inheritedNodeEnv) {
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      "require('./config/loadEnv').loadEnv(); process.stdout.write(String(process.env.NODE_ENV || ''));",
    ],
    {
      cwd: backendRoot,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: inheritedNodeEnv },
    }
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('a real NODE_ENV from the process is kept', () => {
  assert.equal(readLoadedNodeEnv('production'), 'production');
  assert.equal(readLoadedNodeEnv('development'), 'development');
});

test('a polluted NODE_ENV falls back to backend/.env', () => {
  assert.equal(readLoadedNodeEnv('http://localhost:3000'), 'development');
});
