import { Duration, RemovalPolicy, Stack, StackProps, CfnOutput } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as guardduty from 'aws-cdk-lib/aws-guardduty';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as ses from 'aws-cdk-lib/aws-ses';
import { Construct } from 'constructs';
import { PosBrightConfig } from './config';

export const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com';

export function githubProviderArn(account: string): string {
  return `arn:aws:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`;
}

/**
 * Trust policy for GitHub Actions jobs running in one of the given repo environments.
 * A job that names an environment is identified by it, not by its branch, so restrict
 * each environment to its branch in the GitHub repository settings.
 */
export function githubPrincipal(account: string, subjects: string[]): iam.IPrincipal {
  return new iam.FederatedPrincipal(
    githubProviderArn(account),
    {
      StringEquals: { [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com' },
      StringLike: { [`${GITHUB_OIDC_HOST}:sub`]: subjects },
    },
    'sts:AssumeRoleWithWebIdentity'
  );
}

export interface AccountStackProps extends StackProps {
  config: PosBrightConfig;
}

/**
 * Deployed once per AWS account: audit trail, threat detection, spend alert, the email domain
 * and the role GitHub Actions uses to deploy the backend.
 */
export class AccountStack extends Stack {
  constructor(scope: Construct, id: string, props: AccountStackProps) {
    super(scope, id, props);
    const { config } = props;

    const trailBucket = new s3.Bucket(this, 'TrailBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ expiration: Duration.days(365) }],
    });
    new cloudtrail.Trail(this, 'Trail', {
      bucket: trailBucket,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
    });

    if (config.enableGuardDuty) {
      new guardduty.CfnDetector(this, 'GuardDuty', {
        enable: true,
        findingPublishingFrequency: 'SIX_HOURS',
      });
    }

    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: 'posbright-monthly',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: config.monthlyBudgetUsd, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 80,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: config.alarmEmail }],
        },
        {
          notification: {
            notificationType: 'FORECASTED',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: config.alarmEmail }],
        },
      ],
    });

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domainName,
    });
    // DKIM and a custom MAIL FROM domain so verification and reset emails pass SPF and DKIM.
    new ses.EmailIdentity(this, 'MailDomain', {
      identity: ses.Identity.publicHostedZone(zone),
      mailFromDomain: `mail.${config.domainName}`,
    });

    if (config.createGithubOidcProvider) {
      new iam.CfnOIDCProvider(this, 'GithubOidc', {
        url: `https://${GITHUB_OIDC_HOST}`,
        clientIdList: ['sts.amazonaws.com'],
      });
    }

    const { owner, backendRepo } = config.github;
    const environments = Object.values(config.stages).map((s) => s.githubEnvironment);
    const backendDeploy = new iam.Role(this, 'BackendDeployRole', {
      roleName: 'posbright-github-backend-deploy',
      description: 'GitHub Actions: cdk deploy of the POSBright backend and infrastructure',
      maxSessionDuration: Duration.hours(1),
      assumedBy: githubPrincipal(
        this.account,
        environments.map((e) => `repo:${owner}/${backendRepo}:environment:${e}`)
      ),
    });
    // CDK deploys through its bootstrap roles; this role can do nothing else.
    backendDeploy.addToPolicy(
      new iam.PolicyStatement({
        actions: ['sts:AssumeRole'],
        resources: [`arn:aws:iam::${this.account}:role/cdk-hnb659fds-*`],
      })
    );

    new CfnOutput(this, 'BackendDeployRoleArn', { value: backendDeploy.roleArn });
  }
}
