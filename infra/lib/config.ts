import { Node } from 'constructs';

export interface StageConfig {
  name: string;
  branch: string;
  /** GitHub environment the deploy job runs in; it identifies the workflow to AWS. */
  githubEnvironment: string;
  marketingHost: string;
  marketingRedirectHosts: string[];
  appHost: string;
  appRedirectHosts: string[];
  mailFrom: string;
  enableWaf: boolean;
}

export interface GithubConfig {
  owner: string;
  backendRepo: string;
  frontendRepo: string;
  marketingRepo: string;
}

export interface PosBrightConfig {
  account: string;
  region: string;
  domainName: string;
  hostedZoneId: string;
  alarmEmail: string;
  monthlyBudgetUsd: number;
  enableGuardDuty: boolean;
  createGithubOidcProvider: boolean;
  github: GithubConfig;
  stages: Record<string, StageConfig>;
}

function required(node: Node, key: string): string {
  const value = node.tryGetContext(key);
  if (typeof value !== 'string' || !value || value.startsWith('REPLACE_')) {
    throw new Error(`Set "${key}" in cdk.json (or pass -c ${key}=...) before synthesizing.`);
  }
  return value;
}

function flag(node: Node, key: string, fallback: boolean): boolean {
  const value = node.tryGetContext(key);
  if (value === undefined) return fallback;
  return value === true || value === 'true';
}

export function loadConfig(node: Node): PosBrightConfig {
  const account = required(node, 'account');
  const signedIn = process.env.CDK_DEFAULT_ACCOUNT;
  if (signedIn && signedIn !== account) {
    throw new Error(
      `Wrong AWS account: signed in to ${signedIn}, but POSBright deploys only to ${account}. Use the "posbright" profile.`
    );
  }
  const rawStages = node.tryGetContext('stages') || {};
  const stages: Record<string, StageConfig> = {};
  for (const [name, raw] of Object.entries<any>(rawStages)) {
    stages[name] = {
      name,
      branch: raw.branch,
      githubEnvironment: raw.githubEnvironment,
      marketingHost: raw.marketingHost,
      marketingRedirectHosts: raw.marketingRedirectHosts || [],
      appHost: raw.appHost,
      appRedirectHosts: raw.appRedirectHosts || [],
      mailFrom: raw.mailFrom,
      enableWaf: raw.enableWaf !== false,
    };
  }
  return {
    account,
    region: node.tryGetContext('region') || 'ap-south-1',
    domainName: required(node, 'domainName'),
    hostedZoneId: required(node, 'hostedZoneId'),
    alarmEmail: required(node, 'alarmEmail'),
    monthlyBudgetUsd: Number(node.tryGetContext('monthlyBudgetUsd') || 25),
    enableGuardDuty: flag(node, 'enableGuardDuty', true),
    createGithubOidcProvider: flag(node, 'createGithubOidcProvider', true),
    github: node.tryGetContext('github'),
    stages,
  };
}

/** Parameter Store path the API loads its secrets from. */
export function secretsPath(stage: string): string {
  return `/posbright/${stage}`;
}

/** Plain (non-secret) values CI needs to deploy the static sites. */
export function deployParameter(stage: string, name: string): string {
  return `/posbright-deploy/${stage}/${name}`;
}
