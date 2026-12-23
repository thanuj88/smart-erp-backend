/**
 * Copy SSM Parameter Store values under SSM_PARAMETER_PATH into process.env.
 * "/posbright/prod/JWT_SECRET" becomes JWT_SECRET. Secrets never sit in the Lambda configuration;
 * only the role that runs the function can decrypt them. Values already in the environment win.
 */
async function loadParameters(env = process.env, client) {
  const basePath = String(env.SSM_PARAMETER_PATH || '').trim();
  if (!basePath) return 0;
  const { SSMClient, GetParametersByPathCommand } = require('@aws-sdk/client-ssm');
  const ssm = client || new SSMClient({ region: env.AWS_REGION });
  const prefix = basePath.endsWith('/') ? basePath : `${basePath}/`;

  let loaded = 0;
  let NextToken;
  do {
    const page = await ssm.send(
      new GetParametersByPathCommand({ Path: prefix, Recursive: false, WithDecryption: true, NextToken })
    );
    for (const parameter of page.Parameters || []) {
      const name = parameter.Name.slice(prefix.length);
      if (!/^[A-Z][A-Z0-9_]*$/.test(name) || env[name] !== undefined) continue;
      env[name] = parameter.Value;
      loaded += 1;
    }
    NextToken = page.NextToken;
  } while (NextToken);
  return loaded;
}

module.exports = { loadParameters };
