const { UpdateCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
const { getDynamoClient } = require('../config/dynamodb');
const databaseConfig = require('../config/dataStore');

/**
 * express-rate-limit store that keeps fixed-window counters in the main DynamoDB table.
 * The in-memory default counts per process, and on Lambda every instance would have its own
 * count. Items expire through the table's "ttl" attribute.
 */
class DynamoRateLimitStore {
  constructor({ name, client } = {}) {
    if (!name) throw new Error('DynamoRateLimitStore needs a name so limiters do not share counters');
    this.name = name;
    this.client = client;
    this.localKeys = false;
    this.prefix = `RATELIMIT#${name}#`;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  _window(now = Date.now()) {
    const start = Math.floor(now / this.windowMs) * this.windowMs;
    return { start, resetTime: new Date(start + this.windowMs) };
  }

  _keyFor(key, start) {
    return { PK: this.prefix + key, SK: `W#${start}` };
  }

  _client() {
    return this.client || getDynamoClient();
  }

  async _add(key, delta) {
    const { start, resetTime } = this._window();
    const result = await this._client().send(
      new UpdateCommand({
        TableName: databaseConfig.dynamodb.tableName,
        Key: this._keyFor(key, start),
        UpdateExpression: 'ADD hits :delta SET #ttl = if_not_exists(#ttl, :ttl)',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: {
          ':delta': delta,
          ':ttl': Math.ceil(resetTime.getTime() / 1000) + 60,
        },
        ReturnValues: 'UPDATED_NEW',
      })
    );
    return { totalHits: Number(result.Attributes?.hits ?? 0), resetTime };
  }

  increment(key) {
    return this._add(key, 1);
  }

  async decrement(key) {
    await this._add(key, -1);
  }

  async resetKey(key) {
    const { start } = this._window();
    await this._client().send(
      new DeleteCommand({ TableName: databaseConfig.dynamodb.tableName, Key: this._keyFor(key, start) })
    );
  }
}

module.exports = { DynamoRateLimitStore };
