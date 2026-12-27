const { QueryCommand } = require('@aws-sdk/lib-dynamodb');

/**
 * Every item matching a Query. DynamoDB returns at most 1 MB per call, so a single call
 * silently drops the rest; keep reading until no LastEvaluatedKey remains.
 */
async function queryAllItems(client, input) {
  const items = [];
  let startKey;
  do {
    const result = await client.send(
      new QueryCommand(startKey ? { ...input, ExclusiveStartKey: startKey } : input)
    );
    items.push(...(result.Items || []));
    startKey = result.LastEvaluatedKey;
  } while (startKey);
  return items;
}

module.exports = queryAllItems;
