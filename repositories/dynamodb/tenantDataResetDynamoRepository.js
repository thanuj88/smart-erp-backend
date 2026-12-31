const { BatchWriteCommand, QueryCommand } = require('@aws-sdk/lib-dynamodb');
const { getDynamoClient } = require('../../config/dynamodb');
const databaseConfig = require('../../config/dataStore');
const { tenantPk } = require('../../utils/tenant');

const PRESERVED_KEYS = new Set(['METADATA', 'SETTINGS', 'SUBSCRIPTION', 'TRIAL']);
const PRESERVED_PREFIXES = [
  'USER#',
  'BRANCH#',
  'REFRESH_TOKEN#',
  'VERIFY_TOKEN#',
  'RESET_TOKEN#',
  'AUDIT_LOG#',
  'ACTIVITY_LOG#',
  'ROLE#',
  'PERMISSION#',
];
const BATCH_SIZE = 25;
const MAX_BATCH_ATTEMPTS = 8;

function isTenantSetupRecord(item) {
  if (PRESERVED_KEYS.has(item.SK)) return true;
  return PRESERVED_PREFIXES.some((prefix) => item.SK.startsWith(prefix));
}

class TenantDataResetDynamoRepository {
  constructor() {
    this.client = getDynamoClient();
    this.tableName = databaseConfig.dynamodb.tableName;
  }

  async _deleteTenantBusinessData(tenantId) {
    let deletedCount = 0;
    let requests = [];
    let lastEvaluatedKey;

    do {
      const result = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk',
          ExpressionAttributeValues: { ':pk': tenantPk(tenantId) },
          ...(lastEvaluatedKey ? { ExclusiveStartKey: lastEvaluatedKey } : {}),
        })
      );

      for (const record of result.Items || []) {
        if (!isTenantSetupRecord(record)) {
          requests.push({ DeleteRequest: { Key: { PK: record.PK, SK: record.SK } } });
          if (requests.length === BATCH_SIZE) {
            await this._deleteBatch(requests);
            deletedCount += requests.length;
            requests = [];
          }
        }
      }

      lastEvaluatedKey = result.LastEvaluatedKey;
    } while (lastEvaluatedKey);

    if (requests.length) {
      await this._deleteBatch(requests);
      deletedCount += requests.length;
    }

    return deletedCount;
  }

  async _deleteBatch(requests) {
    let remaining = requests;

    for (let attempt = 0; remaining.length && attempt < MAX_BATCH_ATTEMPTS; attempt += 1) {
      const result = await this.client.send(
        new BatchWriteCommand({
          RequestItems: { [this.tableName]: remaining },
        })
      );
      remaining = result.UnprocessedItems?.[this.tableName] || [];
      if (remaining.length && attempt + 1 < MAX_BATCH_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(50 * (2 ** attempt), 1000)));
      }
    }

    if (remaining.length) {
      throw new Error(`DynamoDB did not process ${remaining.length} tenant data deletions`);
    }
  }

  async deleteBusinessData(tenantId) {
    const id = String(tenantId ?? '').trim();
    if (!id || /^0+$/.test(id)) {
      throw Object.assign(new Error('A valid tenant is required'), { status: 400 });
    }

    return this._deleteTenantBusinessData(id);
  }
}

module.exports = new TenantDataResetDynamoRepository();
