import { App, Tags } from 'aws-cdk-lib';
import { AccountStack } from '../lib/account-stack';
import { AppStack } from '../lib/app-stack';
import { loadConfig } from '../lib/config';
import { EdgeStack } from '../lib/edge-stack';

const app = new App();
const config = loadConfig(app.node);
const stageName: string = app.node.tryGetContext('stage') || 'prod';
const stage = config.stages[stageName];
if (!stage) {
  throw new Error(`Unknown stage "${stageName}". Stages in cdk.json: ${Object.keys(config.stages).join(', ')}`);
}

Tags.of(app).add('project', 'posbright');

new AccountStack(app, 'PosBright-Account', {
  env: { account: config.account, region: config.region },
  config,
});

const edge = new EdgeStack(app, `PosBright-${stage.name}-Edge`, {
  env: { account: config.account, region: 'us-east-1' },
  crossRegionReferences: true,
  config,
  stage,
});

const appStack = new AppStack(app, `PosBright-${stage.name}-App`, {
  env: { account: config.account, region: config.region },
  crossRegionReferences: true,
  config,
  stage,
  certificate: edge.certificate,
  webAclArn: edge.webAclArn,
});
Tags.of(edge).add('stage', stage.name);
Tags.of(appStack).add('stage', stage.name);
