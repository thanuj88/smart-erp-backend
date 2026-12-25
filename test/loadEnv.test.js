const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const backendRoot = path.join(__dirname, '..');

// backend/.env is not committed, so the test brings its own.
const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-env-'));
const envFile = path.join(envDir, '.env');
fs.writeFileSync(envFile, 'NODE_ENV=development\n');
after(() => fs.rmSync(envDir, { recursive: true, force: true }));

function readLoadedNodeEnv(inheritedNodeEnv) {
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      "require('./config/loadEnv').loadEnv(process.argv[1]); process.stdout.write(String(process.env.NODE_ENV || ''));",
      envFile,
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

test('a polluted NODE_ENV falls back to the .env file', () => {
  assert.equal(readLoadedNodeEnv('http://localhost:3000'), 'development');
});
