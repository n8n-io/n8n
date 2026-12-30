import { getNodeProxyAgent } from '@n8n/ai-utilities';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from '@smithy/types';
import {
	type AWSRegion,
	getAwsDomain,
	getSystemCredentials,
	assertSupportedAwsRegion,
} from 'n8n-nodes-base/aws-credentials';
import type { ISupplyDataFunctions } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

export type ResolvedAwsCredentials = {
	region: AWSRegion;
	credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider;
	/** Runtime endpoint override from the credential (Bedrock inference), if the user set one. */
	bedrockRuntimeEndpoint?: string;
};

/** An AWS (Assume Role) credential that passed its checks. */
export type AwsRoleSignIn = {
	region: AWSRegion;
	roleArn: string;
	externalId: string;
	roleSessionName: string;
	/** Keys for the STS call. Without them, the STS call uses the identity of the host. */
	stsCredentials?: AwsCredentialIdentity;
	bedrockRuntimeEndpoint?: string;
};

function stringField(data: Record<string, unknown>, name: string): string | undefined {
	const value = data[name];
	return typeof value === 'string' ? value : undefined;
}

/** Reads an AWS (IAM) credential. Needs no node, so a host other than a node can call it. */
export function readAwsKeys(data: Record<string, unknown>): ResolvedAwsCredentials & {
	credentials: AwsCredentialIdentity;
} {
	const region = data.region;
	// Validate before the region is interpolated into service endpoint URLs downstream.
	assertSupportedAwsRegion(region);

	const sessionToken = stringField(data, 'sessionToken');
	return {
		region,
		credentials: {
			accessKeyId: stringField(data, 'accessKeyId') ?? '',
			secretAccessKey: stringField(data, 'secretAccessKey') ?? '',
			...(data.temporaryCredentials === true && sessionToken ? { sessionToken } : {}),
		},
		bedrockRuntimeEndpoint: stringField(data, 'bedrockRuntimeEndpoint'),
	};
}

/** Reads and checks an AWS (Assume Role) credential. Needs no node and sends no request. */
export function readAwsRoleSignIn(data: Record<string, unknown>): AwsRoleSignIn {
	const region = data.region;
	// Validate before the region is interpolated into the STS endpoint URL.
	assertSupportedAwsRegion(region);

	const roleArn = stringField(data, 'roleArn')?.trim();
	if (!roleArn) {
		throw new UserError('Role ARN is required when assuming a role.');
	}
	const externalId = stringField(data, 'externalId')?.trim();
	if (!externalId) {
		throw new UserError('External ID is required when assuming a role.');
	}
	const roleSessionName = stringField(data, 'roleSessionName')?.trim();
	if (!roleSessionName) {
		throw new UserError('Role Session Name is required when assuming a role.');
	}

	const signIn = {
		region,
		roleArn,
		externalId,
		roleSessionName,
		bedrockRuntimeEndpoint: stringField(data, 'bedrockRuntimeEndpoint'),
	};
	if (data.useSystemCredentialsForRole === true) return signIn;

	const stsAccessKeyId = stringField(data, 'stsAccessKeyId')?.trim();
	if (!stsAccessKeyId) {
		throw new UserError('STS Access Key ID is required when not using system credentials.');
	}
	const stsSecretAccessKey = stringField(data, 'stsSecretAccessKey')?.trim();
	if (!stsSecretAccessKey) {
		throw new UserError('STS Secret Access Key is required when not using system credentials.');
	}
	const stsSessionToken = stringField(data, 'stsSessionToken')?.trim();
	return {
		...signIn,
		stsCredentials: {
			accessKeyId: stsAccessKeyId,
			secretAccessKey: stsSecretAccessKey,
			...(stsSessionToken ? { sessionToken: stsSessionToken } : {}),
		},
	};
}

/**
 * Reads the identity of the host on each call. `getSystemCredentials` refuses unless an
 * admin turned on access to AWS system credentials.
 */
export function hostCredentialProvider(region: AWSRegion): AwsCredentialIdentityProvider {
	return async () => {
		const sys = await getSystemCredentials(region);
		if (!sys) {
			throw new UserError(
				'System AWS credentials are required. Please ensure AWS credentials are available via environment variables, instance metadata, or container role.',
			);
		}
		return {
			accessKeyId: sys.accessKeyId,
			secretAccessKey: sys.secretAccessKey,
			...(sys.sessionToken ? { sessionToken: sys.sessionToken } : {}),
		};
	};
}

/** Assumes the role through STS, behind the proxy of the environment. */
export async function createRoleCredentialProvider(
	signIn: AwsRoleSignIn,
): Promise<AwsCredentialIdentityProvider> {
	const stsTarget = `https://sts.${signIn.region}.${getAwsDomain(signIn.region)}`;
	const proxyAgent = getNodeProxyAgent(stsTarget);
	const requestHandler = proxyAgent
		? new NodeHttpHandler({ httpAgent: proxyAgent, httpsAgent: proxyAgent })
		: undefined;

	// Lazy-load the AWS SDK so the ~1.5 MB umbrella (Cognito/SSO clients) isn't
	// pulled in at startup for workflows that never assume an AWS role.
	const { fromTemporaryCredentials } = await import('@aws-sdk/credential-providers');
	return fromTemporaryCredentials({
		params: {
			RoleArn: signIn.roleArn,
			RoleSessionName: signIn.roleSessionName,
			ExternalId: signIn.externalId,
		},
		masterCredentials: signIn.stsCredentials ?? hostCredentialProvider(signIn.region),
		clientConfig: {
			region: signIn.region,
			...(requestHandler ? { requestHandler } : {}),
		},
	});
}

export async function resolveAwsCredentials(
	context: ISupplyDataFunctions,
	itemIndex = 0,
): Promise<ResolvedAwsCredentials> {
	const authentication = context.getNodeParameter('authentication', itemIndex, 'iam') as
		| 'iam'
		| 'assumeRole';

	if (authentication !== 'assumeRole') {
		return readAwsKeys(await context.getCredentials('aws'));
	}

	const signIn = readAwsRoleSignIn(await context.getCredentials('awsAssumeRole'));
	return {
		region: signIn.region,
		credentials: await createRoleCredentialProvider(signIn),
		bedrockRuntimeEndpoint: signIn.bedrockRuntimeEndpoint,
	};
}
