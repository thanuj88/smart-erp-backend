require('dotenv').config();
const {
  DynamoDBClient,
  CreateTableCommand,
  DescribeTableCommand,
  DescribeTimeToLiveCommand,
  UpdateTimeToLiveCommand,
} = require('@aws-sdk/client-dynamodb');
const databaseConfig = require('../config/dataStore');

const TTL_ATTRIBUTE = 'ttl';

async function tableExists(client, tableName) {
  try {
    await client.send(new DescribeTableCommand({ TableName: tableName }));
    return true;
  } catch (err) {
    if (err.name === 'ResourceNotFoundException') return false;
    throw err;
  }
}

async function waitUntilActive(client, tableName) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const described = await client.send(new DescribeTableCommand({ TableName: tableName }));
    if (described.Table?.TableStatus === 'ACTIVE') return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`DynamoDB table "${tableName}" did not become ACTIVE`);
}

async function ensureIdempotencyTtl(client, tableName) {
  await waitUntilActive(client, tableName);
  const described = await client.send(new DescribeTimeToLiveCommand({ TableName: tableName }));
  const status = described.TimeToLiveDescription?.TimeToLiveStatus;
  const attribute = described.TimeToLiveDescription?.AttributeName;
  if ((status === 'ENABLED' || status === 'ENABLING') && attribute === TTL_ATTRIBUTE) {
    console.log(`DynamoDB TTL already ${status.toLowerCase()} on "${tableName}" attribute "${TTL_ATTRIBUTE}".`);
    return;
  }
  if (status === 'ENABLED' || status === 'ENABLING') {
    console.warn(
      `DynamoDB TTL on "${tableName}" is ${status.toLowerCase()} for "${attribute}", not "${TTL_ATTRIBUTE}". Left unchanged.`
    );
    return;
  }

  await client.send(
    new UpdateTimeToLiveCommand({
      TableName: tableName,
      TimeToLiveSpecification: {
        Enabled: true,
        AttributeName: TTL_ATTRIBUTE,
      },
    })
  );
  console.log(`DynamoDB TTL enabled on "${tableName}" attribute "${TTL_ATTRIBUTE}".`);
}

async function initDynamoTable() {
  const { region, endpoint, accessKeyId, secretAccessKey, tableName } = databaseConfig.dynamodb;
  const clientConfig = { region };
  if (endpoint) {
    clientConfig.endpoint = endpoint;
    clientConfig.credentials = { accessKeyId, secretAccessKey };
  }

  const client = new DynamoDBClient(clientConfig);

  if (await tableExists(client, tableName)) {
    console.log(`DynamoDB table "${tableName}" already exists.`);
  } else {
    await client.send(
      new CreateTableCommand({
        TableName: tableName,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'PK', AttributeType: 'S' },
          { AttributeName: 'SK', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'PK', KeyType: 'HASH' },
          { AttributeName: 'SK', KeyType: 'RANGE' },
        ],
      })
    );
    console.log(`DynamoDB table "${tableName}" created successfully.`);
  }

  await ensureIdempotencyTtl(client, tableName);
}

if (require.main === module) {
  initDynamoTable()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = initDynamoTable;
