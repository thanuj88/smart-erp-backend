const harness = require('./helpers/dynamoTestTable');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

let ready = false;
let admin;
let DynamoRateLimitStore;

before(async () => {
  ready = await harness.isReachable();
  if (!ready) return;
  admin = await harness.createTable();
  ({ DynamoRateLimitStore } = require('../utils/dynamoRateLimitStore'));
});

after(async () => {
  if (!ready) return;
  await harness.dropTable(admin);
  require('../config/dynamodb').getDynamoClient().destroy();
});

const it = (name, fn) =>
  test(name, async (t) => {
    if (!ready) return t.skip('DynamoDB Local is not running');
    return fn(t);
  });

it('counts hits per key within the window and reports when the window resets', async () => {
  const store = new DynamoRateLimitStore({ name: 'login-test' });
  store.init({ windowMs: 60 * 1000 });

  const first = await store.increment('1.2.3.4');
  const second = await store.increment('1.2.3.4');
  const other = await store.increment('5.6.7.8');

  assert.equal(first.totalHits, 1);
  assert.equal(second.totalHits, 2);
  assert.equal(other.totalHits, 1);
  assert.ok(second.resetTime instanceof Date);
  assert.ok(second.resetTime.getTime() > Date.now());
});

it('decrement and resetKey undo counted hits', async () => {
  const store = new DynamoRateLimitStore({ name: 'reset-test' });
  store.init({ windowMs: 60 * 1000 });

  await store.increment('k');
  await store.increment('k');
  await store.decrement('k');
  assert.equal((await store.increment('k')).totalHits, 2);

  await store.resetKey('k');
  assert.equal((await store.increment('k')).totalHits, 1);
});

it('two limiters with different names never share a counter', async () => {
  const a = new DynamoRateLimitStore({ name: 'a' });
  const b = new DynamoRateLimitStore({ name: 'b' });
  a.init({ windowMs: 60 * 1000 });
  b.init({ windowMs: 60 * 1000 });

  await a.increment('same-key');
  await a.increment('same-key');
  assert.equal((await b.increment('same-key')).totalHits, 1);
});

it('a store without a name is refused', () => {
  assert.throws(() => new DynamoRateLimitStore({}), /needs a name/);
});
