import * as path from 'path';
import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as codedeploy from 'aws-cdk-lib/aws-codedeploy';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as triggers from 'aws-cdk-lib/triggers';
import { Construct } from 'constructs';
import { githubPrincipal } from './account-stack';
import { PosBrightConfig, StageConfig, deployParameter, secretsPath } from './config';

const BACKEND_ROOT = path.join(__dirname, '..', '..');

export interface AppStackProps extends StackProps {
  config: PosBrightConfig;
  stage: StageConfig;
  certificate: acm.ICertificate;
  webAclArn?: string;
}

export class AppStack extends Stack {
  constructor(scope: Construct, id: string, props: AppStackProps) {
    super(scope, id, props);
    const { config, stage } = props;
    const prefix = `posbright-${stage.name}`;

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domainName,
    });

    // ---------- Data ----------
    const table = new dynamodb.TableV2(this, 'Table', {
      tableName: prefix,
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: 'ttl',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const privateBucket = (name: string, versionDays: number) =>
      new s3.Bucket(this, name, {
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        encryption: s3.BucketEncryption.S3_MANAGED,
        enforceSSL: true,
        versioned: true,
        objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
        removalPolicy: RemovalPolicy.RETAIN,
        lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(versionDays) }],
      });
    const appBucket = privateBucket('AppSiteBucket', 30);
    const marketingBucket = privateBucket('MarketingSiteBucket', 30);
    const mediaBucket = privateBucket('MediaBucket', 90);

    // ---------- Secrets ----------
    // Shared between CloudFront and the API so requests that skip CloudFront (and its WAF) are refused.
    const originSecret = new secretsmanager.Secret(this, 'OriginVerifySecret', {
      description: `${prefix}: header CloudFront sends to the API origin`,
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });
    const originSecretValue = originSecret.secretValue.unsafeUnwrap();

    // ---------- API (Lambda) ----------
    const ssmPath = secretsPath(stage.name);
    const environment: Record<string, string> = {
      NODE_ENV: 'production',
      NODE_OPTIONS: '--enable-source-maps',
      DYNAMODB_TABLE: table.tableName,
      UPLOADS_BUCKET: mediaBucket.bucketName,
      SSM_PARAMETER_PATH: ssmPath,
      APP_URL: `https://${stage.appHost}`,
      TRUST_PROXY: '1',
      DB_AUTO_INIT: 'false',
      RATE_LIMIT_STORE: 'dynamodb',
      MAIL_TRANSPORT: 'ses',
      MAIL_FROM: stage.mailFrom,
      ORIGIN_VERIFY_SECRET: originSecretValue,
    };

    const backendFunction = (name: string, entry: string, timeout: Duration) =>
      new NodejsFunction(this, name, {
        entry: path.join(BACKEND_ROOT, entry),
        handler: 'handler',
        projectRoot: BACKEND_ROOT,
        depsLockFilePath: path.join(BACKEND_ROOT, 'package-lock.json'),
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        // bcrypt hashing at sign-in is CPU bound; Lambda CPU scales with memory.
        memorySize: 1024,
        timeout,
        environment,
        logGroup: new logs.LogGroup(this, `${name}Logs`, {
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
        bundling: {
          format: OutputFormat.CJS,
          target: 'node22',
          minify: true,
          sourceMap: true,
          externalModules: ['pg-native'],
        },
      });

    const apiFn = backendFunction('ApiFunction', 'lambda/api.js', Duration.seconds(29));
    const seedFn = backendFunction('SeedFunction', 'lambda/bootstrap.js', Duration.minutes(2));

    for (const fn of [apiFn, seedFn]) {
      table.grantReadWriteData(fn);
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParametersByPath'],
          resources: [
            `arn:aws:ssm:${this.region}:${this.account}:parameter${ssmPath}`,
            `arn:aws:ssm:${this.region}:${this.account}:parameter${ssmPath}/*`,
          ],
        })
      );
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['kms:Decrypt'],
          resources: [`arn:aws:kms:${this.region}:${this.account}:key/*`],
          conditions: { StringEquals: { 'kms:ViaService': `ssm.${this.region}.amazonaws.com` } },
        })
      );
    }
    mediaBucket.grantRead(apiFn, 'uploads/*');
    mediaBucket.grantPut(apiFn, 'uploads/*');
    mediaBucket.grantDelete(apiFn, 'uploads/*');
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ses:SendEmail', 'ses:SendRawEmail'],
        resources: [`arn:aws:ses:${this.region}:${this.account}:identity/*`],
      })
    );

    // Seeds RBAC roles, plans and the super admin after each release that changes the code.
    new triggers.Trigger(this, 'SeedAfterDeploy', {
      handler: seedFn,
      executeAfter: [table],
      executeOnHandlerChange: true,
      timeout: Duration.minutes(3),
    });

    // Every release becomes a new version; CodeDeploy shifts traffic gradually and rolls back on errors.
    const liveAlias = new lambda.Alias(this, 'ApiLive', {
      aliasName: 'live',
      version: apiFn.currentVersion,
    });

    const httpApi = new apigw.HttpApi(this, 'HttpApi', {
      apiName: prefix,
      createDefaultStage: false,
      defaultIntegration: new HttpLambdaIntegration('ApiIntegration', liveAlias),
    });
    const apiStage = new apigw.HttpStage(this, 'HttpApiStage', {
      httpApi,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: 50, burstLimit: 100 },
    });
    const accessLogs = new logs.LogGroup(this, 'ApiAccessLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    (apiStage.node.defaultChild as apigw.CfnStage).accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({
        requestId: '$context.requestId',
        ip: '$context.identity.sourceIp',
        method: '$context.httpMethod',
        path: '$context.path',
        status: '$context.status',
        latencyMs: '$context.responseLatency',
        error: '$context.integrationErrorMessage',
      }),
    };

    // ---------- Monitoring ----------
    const alerts = new sns.Topic(this, 'Alerts', { displayName: `${prefix} alerts` });
    alerts.addSubscription(new subscriptions.EmailSubscription(config.alarmEmail));
    const alarm = (name: string, metric: cloudwatch.IMetric, threshold: number) => {
      const a = new cloudwatch.Alarm(this, name, {
        metric,
        threshold,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(new cwActions.SnsAction(alerts));
      return a;
    };
    const fiveMinutes = { period: Duration.minutes(5), statistic: 'Sum' };
    const apiErrors = alarm('ApiFunctionErrors', liveAlias.metricErrors({ period: Duration.minutes(1), statistic: 'Sum' }), 3);
    alarm('ApiFunctionThrottles', liveAlias.metricThrottles(fiveMinutes), 1);
    alarm('Api5xx', httpApi.metricServerError(fiveMinutes), 5);

    new codedeploy.LambdaDeploymentGroup(this, 'ApiDeployment', {
      alias: liveAlias,
      deploymentConfig: codedeploy.LambdaDeploymentConfig.CANARY_10PERCENT_5MINUTES,
      alarms: [apiErrors],
    });

    // ---------- CloudFront ----------
    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(730),
          includeSubdomains: true,
          preload: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
      },
    });

    const viewerFunction = (name: string, code: string) =>
      new cloudfront.Function(this, name, {
        runtime: cloudfront.FunctionRuntime.JS_2_0,
        code: cloudfront.FunctionCode.fromInline(code),
      });
    const redirectBlock = (canonicalHost: string) => `
  var host = request.headers.host ? request.headers.host.value : '';
  if (host && host !== '${canonicalHost}') {
    return { statusCode: 301, statusDescription: 'Moved Permanently',
      headers: { location: { value: 'https://${canonicalHost}' + request.uri } } };
  }`;

    // React Router paths (no file extension) get index.html; other hosts redirect to the app host.
    const appRequest = viewerFunction(
      'AppViewerRequest',
      `function handler(event) {
  var request = event.request;${redirectBlock(stage.appHost)}
  var uri = request.uri;
  if (uri.lastIndexOf('.') <= uri.lastIndexOf('/')) request.uri = '/index.html';
  return request;
}`
    );
    // The API sees CloudFront's address; this passes the real client IP, overwriting anything sent.
    const apiRequest = viewerFunction(
      'ApiViewerRequest',
      `function handler(event) {
  var request = event.request;
  request.headers['x-viewer-ip'] = { value: event.viewer.ip };
  return request;
}`
    );
    const marketingRequest = viewerFunction(
      'MarketingViewerRequest',
      `function handler(event) {
  var request = event.request;${redirectBlock(stage.marketingHost)}
  var uri = request.uri;
  if (uri.endsWith('/')) request.uri = uri + 'index.html';
  else if (uri.lastIndexOf('.') <= uri.lastIndexOf('/')) request.uri = uri + '/index.html';
  return request;
}`
    );

    const distributionDefaults = {
      certificate: props.certificate,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      webAclId: props.webAclArn,
    };
    const staticBehavior = (bucket: s3.IBucket, fn: cloudfront.IFunction): cloudfront.BehaviorOptions => ({
      origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: securityHeaders,
      compress: true,
      functionAssociations: [{ function: fn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
    });
    const mediaBehavior: cloudfront.BehaviorOptions = {
      origin: origins.S3BucketOrigin.withOriginAccessControl(mediaBucket),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: securityHeaders,
    };

    const apiDomain = `${httpApi.apiId}.execute-api.${this.region}.amazonaws.com`;
    const appDistribution = new cloudfront.Distribution(this, 'AppDistribution', {
      ...distributionDefaults,
      comment: `${prefix} app`,
      domainNames: [stage.appHost, ...stage.appRedirectHosts],
      defaultRootObject: 'index.html',
      defaultBehavior: staticBehavior(appBucket, appRequest),
      additionalBehaviors: {
        '/api/*': {
          origin: new origins.HttpOrigin(apiDomain, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
            customHeaders: { 'X-Origin-Verify': originSecretValue },
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeaders,
          functionAssociations: [{ function: apiRequest, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        },
        '/uploads/products/*': mediaBehavior,
        '/uploads/receipts/*': mediaBehavior,
      },
    });
    // ID photos are only served by the authenticated API, never by CloudFront.
    mediaBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
        actions: ['s3:GetObject'],
        resources: [mediaBucket.arnForObjects('uploads/private/*')],
      })
    );

    const marketingDistribution = new cloudfront.Distribution(this, 'MarketingDistribution', {
      ...distributionDefaults,
      comment: `${prefix} marketing`,
      domainNames: [stage.marketingHost, ...stage.marketingRedirectHosts],
      defaultRootObject: 'index.html',
      defaultBehavior: staticBehavior(marketingBucket, marketingRequest),
    });

    // ---------- DNS ----------
    const aliasRecords = (name: string, hosts: string[], distribution: cloudfront.IDistribution) => {
      const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution));
      hosts.forEach((host, i) => {
        new route53.ARecord(this, `${name}A${i}`, { zone, recordName: host, target });
        new route53.AaaaRecord(this, `${name}Aaaa${i}`, { zone, recordName: host, target });
      });
    };
    aliasRecords('App', [stage.appHost, ...stage.appRedirectHosts], appDistribution);
    aliasRecords('Marketing', [stage.marketingHost, ...stage.marketingRedirectHosts], marketingDistribution);

    // ---------- Static site deploys from GitHub ----------
    const sites = [
      { key: 'app', bucket: appBucket, distribution: appDistribution, repo: config.github.frontendRepo },
      { key: 'marketing', bucket: marketingBucket, distribution: marketingDistribution, repo: config.github.marketingRepo },
    ];
    for (const site of sites) {
      new ssm.StringParameter(this, `${site.key}BucketParam`, {
        parameterName: deployParameter(stage.name, `${site.key}-bucket`),
        stringValue: site.bucket.bucketName,
      });
      new ssm.StringParameter(this, `${site.key}DistributionParam`, {
        parameterName: deployParameter(stage.name, `${site.key}-distribution`),
        stringValue: site.distribution.distributionId,
      });
      if (!site.repo) continue;

      const role = new iam.Role(this, `${site.key}DeployRole`, {
        roleName: `${prefix}-github-${site.key}-deploy`,
        description: `GitHub Actions: upload the ${site.key} site for ${stage.name}`,
        maxSessionDuration: Duration.hours(1),
        assumedBy: githubPrincipal(this.account, [
          `repo:${config.github.owner}/${site.repo}:environment:${stage.githubEnvironment}`,
        ]),
      });
      site.bucket.grantReadWrite(role);
      site.bucket.grantDelete(role);
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['cloudfront:CreateInvalidation'],
          resources: [`arn:aws:cloudfront::${this.account}:distribution/${site.distribution.distributionId}`],
        })
      );
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter/posbright-deploy/${stage.name}/*`],
        })
      );
      new CfnOutput(this, `${site.key}DeployRoleArn`, { value: role.roleArn });
    }

    new CfnOutput(this, 'AppUrl', { value: `https://${stage.appHost}` });
    new CfnOutput(this, 'MarketingUrl', { value: `https://${stage.marketingHost}` });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'SecretsPath', { value: ssmPath });
  }
}
