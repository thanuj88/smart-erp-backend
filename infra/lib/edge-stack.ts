import { Stack, StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import { PosBrightConfig, StageConfig } from './config';

export interface EdgeStackProps extends StackProps {
  config: PosBrightConfig;
  stage: StageConfig;
}

/**
 * Resources CloudFront requires in us-east-1: the TLS certificate and the WAF web ACL.
 */
export class EdgeStack extends Stack {
  readonly certificate: acm.ICertificate;
  readonly webAclArn?: string;

  constructor(scope: Construct, id: string, props: EdgeStackProps) {
    super(scope, id, props);
    const { config, stage } = props;

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domainName,
    });

    const hosts = [
      stage.appHost,
      ...stage.appRedirectHosts,
      stage.marketingHost,
      ...stage.marketingRedirectHosts,
    ];
    this.certificate = new acm.Certificate(this, 'Certificate', {
      domainName: hosts[0],
      subjectAlternativeNames: hosts.slice(1),
      validation: acm.CertificateValidation.fromDns(zone),
    });

    if (stage.enableWaf) {
      this.webAclArn = this.createWebAcl(stage).attrArn;
    }
  }

  private createWebAcl(stage: StageConfig): wafv2.CfnWebACL {
    const visibility = (metricName: string) => ({
      cloudWatchMetricsEnabled: true,
      sampledRequestsEnabled: true,
      metricName,
    });
    const managed = (
      priority: number,
      name: string,
      ruleActionOverrides?: wafv2.CfnWebACL.RuleActionOverrideProperty[]
    ): wafv2.CfnWebACL.RuleProperty => ({
      name,
      priority,
      overrideAction: { none: {} },
      statement: { managedRuleGroupStatement: { vendorName: 'AWS', name, ruleActionOverrides } },
      visibilityConfig: visibility(name),
    });

    return new wafv2.CfnWebACL(this, 'WebAcl', {
      name: `posbright-${stage.name}`,
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: visibility(`posbright-${stage.name}`),
      rules: [
        {
          // Credential stuffing and password-reset abuse, counted per client IP across all instances.
          name: 'RateLimitAuth',
          priority: 0,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 100,
              evaluationWindowSec: 300,
              aggregateKeyType: 'IP',
              scopeDownStatement: {
                byteMatchStatement: {
                  fieldToMatch: { uriPath: {} },
                  positionalConstraint: 'STARTS_WITH',
                  searchString: '/api/auth/',
                  textTransformations: [{ priority: 0, type: 'LOWERCASE' }],
                },
              },
            },
          },
          visibilityConfig: visibility('RateLimitAuth'),
        },
        {
          // Several tills in one shop share a public IP, so the overall cap is generous.
          name: 'RateLimitAll',
          priority: 1,
          action: { block: {} },
          statement: {
            rateBasedStatement: { limit: 3000, evaluationWindowSec: 300, aggregateKeyType: 'IP' },
          },
          visibilityConfig: visibility('RateLimitAll'),
        },
        managed(2, 'AWSManagedRulesAmazonIpReputationList'),
        // Product photos and ID photos are posted as base64 JSON, larger than the 8 KB body rule allows.
        managed(3, 'AWSManagedRulesCommonRuleSet', [
          { name: 'SizeRestrictions_BODY', actionToUse: { count: {} } },
        ]),
        managed(4, 'AWSManagedRulesKnownBadInputsRuleSet'),
      ],
    });
  }
}
