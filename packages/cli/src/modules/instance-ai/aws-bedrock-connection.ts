import type { InstanceAiConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { AwsBedrockModelConfig } from '@n8n/instance-ai';
import {
	createRoleCredentialProvider,
	hostCredentialProvider,
	readAwsKeys,
	readAwsRoleSignIn,
	type AwsRoleSignIn,
} from '@n8n/n8n-nodes-langchain/aws';
import { LruCache } from '@n8n/utils/lru-cache';
import { singleFlight } from '@n8n/utils/promise/single-flight';
import {
	assertSupportedAwsRegion,
	getAwsDomain,
	validateBedrockEndpointOverride,
	type AWSRegion,
} from 'n8n-nodes-base/aws-credentials';
import { isNodeParameters, NodeHelpers } from 'n8n-workflow';
import { createHmac, randomBytes } from 'node:crypto';

import { CredentialTypes } from '@/credential-types';

type AwsCredentialProvider = NonNullable<AwsBedrockModelConfig['credentialProvider']>;

type AwsCredentials = Awaited<ReturnType<AwsCredentialProvider>>;

type AwsAuth =
	| { type: 'keys'; credentials: AwsCredentials }
	| { type: 'role'; role: AwsRoleSignIn }
	| { type: 'host' };

/** How n8n signs in to Bedrock, after the checks of a credential or of the environment. */
export interface AwsBedrockSignIn {
	region: AWSRegion;
	baseURL: string;
	auth: AwsAuth;
}

/** A provider holds keys or a role, so a changed or discarded login must not stay for good. */
const MAX_CREDENTIAL_PROVIDERS = 20;

const RENEW_BEFORE_EXPIRY_MS = 5 * Time.minutes.toMilliseconds;

/** The identity of the host states no expiry, so n8n reads it again after this time. */
const UNDATED_CREDENTIALS_TTL_MS = Time.minutes.toMilliseconds;

/**
 * The endpoint override, or else the endpoint of the region. n8n sets the regional endpoint
 * itself: the model client does not know the domain of each AWS partition, and it reads an
 * endpoint from the environment of the host. A URL with a login would show up, password
 * included, in transport errors.
 */
function readBedrockEndpoint(endpoint: string | undefined, region: AWSRegion): string {
	if (!endpoint?.trim()) return `https://bedrock-runtime.${region}.${getAwsDomain(region)}`;
	const baseURL = validateBedrockEndpointOverride(endpoint.trim(), region);
	const { username, password } = new URL(baseURL);
	if (username || password) {
		throw new UserError('The Bedrock endpoint carries a user name or a password');
	}
	return baseURL;
}

function readSignIn(type: string, data: Record<string, unknown>): AwsBedrockSignIn {
	if (type === 'awsAssumeRole') {
		const role = readAwsRoleSignIn(data);
		return {
			region: role.region,
			baseURL: readBedrockEndpoint(role.bedrockRuntimeEndpoint, role.region),
			auth: { type: 'role', role },
		};
	}
	const { region, credentials, bedrockRuntimeEndpoint } = readAwsKeys(data);
	return {
		region,
		baseURL: readBedrockEndpoint(bedrockRuntimeEndpoint, region),
		auth: { type: 'keys', credentials },
	};
}

/**
 * Reads and checks an `aws` or `awsAssumeRole` credential. Sends no request. Stored data has
 * no default values and keeps the values of hidden fields, so it is read as a node reads it.
 */
export function readAwsBedrockCredential(
	type: string,
	data: Record<string, unknown>,
): AwsBedrockSignIn {
	const properties = Container.get(CredentialTypes).getProperties(type);
	const values = isNodeParameters(data)
		? NodeHelpers.getNodeParameters(properties, data, true, false, null, null)
		: null;
	return readSignIn(type, values ?? data);
}

/** Reads the environment variables with the checks of the saved credential types. */
export function readAwsBedrockEnvironment(
	env: InstanceAiConfig,
	systemCredentialsAccess: boolean,
): AwsBedrockSignIn {
	const region = env.bedrockRegion.trim();
	const accessKeyId = env.bedrockAccessKeyId.trim();
	const secretAccessKey = env.bedrockSecretAccessKey.trim();
	const sessionToken = env.bedrockSessionToken.trim();
	if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
		throw new UserError(
			'Set both N8N_INSTANCE_AI_BEDROCK_ACCESS_KEY_ID and N8N_INSTANCE_AI_BEDROCK_SECRET_ACCESS_KEY, or neither',
		);
	}
	const useHostIdentity = !accessKeyId;
	if (useHostIdentity && !systemCredentialsAccess) {
		throw new UserError(
			'Without access keys, n8n uses the AWS identity of the host, which needs N8N_AWS_SYSTEM_CREDENTIALS_ACCESS_ENABLED=true',
		);
	}

	if (env.bedrockRoleArn.trim()) {
		return readSignIn('awsAssumeRole', {
			region,
			roleArn: env.bedrockRoleArn,
			externalId: env.bedrockExternalId,
			roleSessionName: env.bedrockRoleSessionName,
			useSystemCredentialsForRole: useHostIdentity,
			stsAccessKeyId: accessKeyId,
			stsSecretAccessKey: secretAccessKey,
			stsSessionToken: sessionToken,
			bedrockRuntimeEndpoint: env.bedrockEndpoint,
		});
	}
	if (!useHostIdentity) {
		return readSignIn('aws', {
			region,
			accessKeyId,
			secretAccessKey,
			temporaryCredentials: true,
			sessionToken,
			bedrockRuntimeEndpoint: env.bedrockEndpoint,
		});
	}
	assertSupportedAwsRegion(region);
	return {
		region,
		baseURL: readBedrockEndpoint(env.bedrockEndpoint, region),
		auth: { type: 'host' },
	};
}

function renewTime(expiration: Date | undefined): number {
	const now = Date.now();
	if (!expiration) return now + UNDATED_CREDENTIALS_TTL_MS;
	const lifetime = expiration.getTime() - now;
	// Half the lifetime at most, so short-lived credentials are not renewed on every call
	return now + lifetime - Math.min(RENEW_BEFORE_EXPIRY_MS, lifetime / 2);
}

/** The model client asks for credentials on each request, so they are kept until shortly before they expire. */
function reuseUntilExpiry(
	load: () => Promise<AwsCredentials & { expiration?: Date }>,
): AwsCredentialProvider {
	let cached: { credentials: AwsCredentials; renewAt: number } | undefined;
	const renew = singleFlight(async () => {
		const { accessKeyId, secretAccessKey, sessionToken, expiration } = await load();
		const credentials = { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) };
		cached = { credentials, renewAt: renewTime(expiration) };
		return credentials;
	});
	return async () => (cached && cached.renewAt > Date.now() ? cached.credentials : await renew());
}

/** Turns an AWS sign-in into the connection part of a Bedrock model config. */
@Service()
export class AwsBedrockConnection {
	/** A model config is built again for each run and each side model, so the credentials are kept here. */
	private readonly credentialProviders = new LruCache<string, AwsCredentialProvider>(
		MAX_CREDENTIAL_PROVIDERS,
	);

	/** The digests are made from secrets, so they use a key that never leaves this process. */
	private readonly digestKey = randomBytes(32);

	toConnection({
		region,
		baseURL,
		auth,
	}: AwsBedrockSignIn): Omit<AwsBedrockModelConfig, 'kind' | 'id'> {
		if (auth.type === 'keys') return { region, baseURL, ...auth.credentials };
		return { region, baseURL, credentialProvider: this.credentialProviderFor(region, auth) };
	}

	private credentialProviderFor(
		region: AWSRegion,
		auth: Exclude<AwsAuth, { type: 'keys' }>,
	): AwsCredentialProvider {
		const key = this.digest({ region, auth });
		let provider = this.credentialProviders.get(key);
		if (!provider) {
			// A role gets a new STS client for each renewal, because a client keeps the first host identity
			const load =
				auth.type === 'role'
					? async () => await (await createRoleCredentialProvider(auth.role))()
					: hostCredentialProvider(region);
			provider = reuseUntilExpiry(load);
			this.credentialProviders.set(key, provider);
		}
		return provider;
	}

	private digest(value: unknown): string {
		return createHmac('sha256', this.digestKey).update(JSON.stringify(value)).digest('base64url');
	}
}
