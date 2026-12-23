import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { ICredentialContext } from 'n8n-workflow';
import { z } from 'zod/v3';

import { IdentifierValidationError, ITokenIdentifier } from './identifier-interface';
import { OAuth2MetadataHttpClient } from './oauth2-metadata-http-client';
import { assertAudience, OAuth2OptionsSchema, settingsFingerprint, sha256 } from './oauth2-utils';

import { CacheService } from '@n8n/backend-services';

// Cap at 5 minutes to ensure periodic revalidation
const MAX_TOKEN_CACHE_TIMEOUT = 5 * Time.minutes.toMilliseconds;
const DEFAULT_CACHE_TIMEOUT = 60 * Time.seconds.toMilliseconds; // 60 seconds

export const OAuth2IntrospectionOptionsSchema = z.object({
	...OAuth2OptionsSchema.shape,
	validation: z.literal('oauth2-introspection'),
	clientId: z.string().trim().min(1, 'Client ID is required'),
	clientSecret: z.string().trim().min(1, 'Client Secret is required'),
});

type OAuth2IntrospectionOptions = z.infer<typeof OAuth2IntrospectionOptionsSchema>;

const OAuth2MetadataSchema = z.object({
	issuer: z.string().url(),
	introspection_endpoint: z.string().url(),
	// This could be an well defined enum, but to make sure we are not failing validation
	// of unknown values, we keep it as string
	introspection_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});

type OAuth2Metadata = z.infer<typeof OAuth2MetadataSchema>;

export const TokenIntrospectionResponseSchema = z
	.object({
		// Core fields
		active: z.boolean(),

		// Standard optional fields
		scope: z.string().optional(),
		client_id: z.string().optional(),
		username: z.string().optional(),
		token_type: z.string().optional(),
		exp: z.number().int().optional(),
		iat: z.number().int().optional(),
		nbf: z.number().int().optional(),
		sub: z.string().optional(),
		aud: z.union([z.string(), z.array(z.string())]).optional(),
		iss: z.string().optional(),
		jti: z.string().optional(),
	})
	.passthrough(); // Allow additional custom claims

export type TokenIntrospectionResponse = z.infer<typeof TokenIntrospectionResponseSchema>;

const CACHE_PREFIX = 'oauth2-introspection-identifier';

@Service()
export class OAuth2TokenIntrospectionIdentifier implements ITokenIdentifier {
	constructor(
		private readonly logger: Logger,
		private readonly cache: CacheService,
		private readonly http: OAuth2MetadataHttpClient,
		private readonly instanceSettings: InstanceSettings,
	) {}

	async validateOptions(identifierOptions: Record<string, unknown>): Promise<void> {
		const options = this.parseOptions(identifierOptions);
		let metadata;
		try {
			metadata = await this.fetchMetadata(options, true);
		} catch (error) {
			if (error instanceof IdentifierValidationError) {
				throw error;
			}
			this.logger.error(`Failed to reach OAuth2 metadata URL ${options.metadataUri}`, {
				error,
			});
			throw new IdentifierValidationError(
				`Could not reach metadata URL: ${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
		if (!metadata.introspection_endpoint) {
			this.logger.error('Metadata does not contain an introspection endpoint');
			throw new IdentifierValidationError('Metadata does not contain an introspection endpoint');
		}
		if (metadata.introspection_endpoint_auth_methods_supported) {
			const supportedMethods = metadata.introspection_endpoint_auth_methods_supported;
			if (
				!supportedMethods.includes('client_secret_basic') &&
				!supportedMethods.includes('client_secret_post')
			) {
				this.logger.error(
					'No supported client authentication method for introspection endpoint, supported options are client_secret_basic and client_secret_post',
				);
				throw new IdentifierValidationError(
					'No supported client authentication method for introspection endpoint, supported options are client_secret_basic and client_secret_post',
				);
			}
		}
	}

	async resolve(
		context: ICredentialContext,
		identifierOptions: Record<string, unknown>,
	): Promise<string> {
		const options = this.parseOptions(identifierOptions);
		const metadata = await this.fetchMetadata(options);

		const hashedToken = sha256(context.identity);

		// Resolvers share this cache. Key on everything introspection depends on, so a
		// resolver only gets a subject that its own client and checks would accept.
		const optionsFingerprint = settingsFingerprint(this.instanceSettings.hmacSignatureSecret, [
			options.metadataUri,
			metadata.introspection_endpoint,
			options.clientId,
			options.clientSecret,
			options.subjectClaim,
			options.expectedAudience,
		]);
		const identifierCacheKey = `${CACHE_PREFIX}:subject:${metadata.issuer}:${optionsFingerprint}:${hashedToken}`;
		const cached = await this.cache.get<string>(identifierCacheKey);
		if (cached) {
			return cached;
		}

		const { subject, ttl: ttlOverwrite } = await this.resolveBasedOnTokenIntrospection(
			metadata,
			options,
			context,
		);

		// `??`, not truthiness: a zero TTL means the token is spent, and caching the
		// subject under the default would keep resolving it after it expired.
		const ttl = ttlOverwrite ?? DEFAULT_CACHE_TIMEOUT;
		if (ttl > 0) {
			await this.cache.set(identifierCacheKey, subject, ttl);
		}
		return subject;
	}

	// ------------------------ Private Methods ----------------------- //

	private parseOptions(options: Record<string, unknown>): OAuth2IntrospectionOptions {
		try {
			return OAuth2IntrospectionOptionsSchema.parse(options);
		} catch (error) {
			this.logger.error('Invalid OAuth2 identifier options', { error });
			throw new IdentifierValidationError('Invalid OAuth2 identifier options', {
				cause: error,
			});
		}
	}

	private async fetchMetadata(
		options: OAuth2IntrospectionOptions,
		skipCache: boolean = false,
	): Promise<OAuth2Metadata> {
		return await this.http.fetchMetadata(OAuth2MetadataSchema, {
			metadataUri: options.metadataUri,
			cachePrefix: CACHE_PREFIX,
			skipCache,
		});
	}

	private buildClientBasicRequest(options: OAuth2IntrospectionOptions): {
		headers: Record<string, string>;
		params: Record<string, string>;
	} {
		const authHeaders: Record<string, string> = {};
		const authParams: Record<string, string> = {};

		const credentials = Buffer.from(
			`${encodeURIComponent(options.clientId)}:${encodeURIComponent(options.clientSecret)}`,
		).toString('base64');
		authHeaders['Authorization'] = `Basic ${credentials}`;

		return { headers: authHeaders, params: authParams };
	}

	private buildClientPostRequest(options: OAuth2IntrospectionOptions): {
		headers: Record<string, string>;
		params: Record<string, string>;
	} {
		const authHeaders: Record<string, string> = {};
		const authParams: Record<string, string> = {};

		authParams['client_id'] = options.clientId;
		authParams['client_secret'] = options.clientSecret;

		return { headers: authHeaders, params: authParams };
	}

	private parseIntrospectionResponse(data: unknown): TokenIntrospectionResponse {
		try {
			return TokenIntrospectionResponseSchema.parse(data);
		} catch (error) {
			this.logger.error('Invalid token introspection response format', { error });
			throw new IdentifierValidationError('Invalid token introspection response format');
		}
	}

	private async resolveBasedOnTokenIntrospection(
		metadata: OAuth2Metadata,
		options: OAuth2IntrospectionOptions,
		context: ICredentialContext,
	): Promise<{ subject: string; ttl?: number }> {
		// Use token introspection to validate and get subject
		const supportedMethods = metadata.introspection_endpoint_auth_methods_supported;
		const useBasic = !supportedMethods || supportedMethods.includes('client_secret_basic');
		const usePost = !useBasic && supportedMethods?.includes('client_secret_post');

		let authHeaders: Record<string, string> = {};
		let authParams: Record<string, string> = {};

		if (useBasic) {
			const result = this.buildClientBasicRequest(options);
			authHeaders = result.headers;
			authParams = result.params;
		} else if (usePost) {
			const result = this.buildClientPostRequest(options);
			authHeaders = result.headers;
			authParams = result.params;
		} else {
			this.logger.error('No supported client authentication method for introspection endpoint');
			throw new IdentifierValidationError(
				'No supported client authentication method for introspection endpoint',
			);
		}

		const params = new URLSearchParams({
			token: context.identity,
			...authParams,
		});

		const response = await this.http.requestFull({
			url: metadata.introspection_endpoint,
			method: 'POST',
			body: params,
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...authHeaders },
			json: true,
		});

		if (response.statusCode !== 200) {
			this.logger.error('Token introspection failed', {
				status: response.statusCode,
				data: response.body,
			});
			throw new IdentifierValidationError('Token introspection failed');
		}

		const introspectionData = this.parseIntrospectionResponse(response.body);

		if (!introspectionData.active) {
			this.logger.error('Token is not active according to introspection response');
			throw new IdentifierValidationError('Token is not active');
		}

		// Client authentication proves the IdP will answer us; `active` proves the token
		// is live. Neither says it was addressed to us, so bind it before trusting a
		// subject. Opt-in: with no audience configured there is nothing to compare against.
		if (options.expectedAudience) {
			assertAudience(introspectionData, options.expectedAudience);
		} else {
			this.logger.warn(
				'OAuth2 resolver has no expected audience configured, so access tokens are not bound to this instance. Set an expected audience on the resolver.',
				{ issuer: metadata.issuer },
			);
		}

		const subject = introspectionData[options.subjectClaim];
		if (!subject) {
			this.logger.error(
				`Token introspection response missing subject claim (${options.subjectClaim})`,
			);
			throw new IdentifierValidationError(
				`Token introspection response missing subject claim (${options.subjectClaim})`,
			);
		}

		const subjectStr = String(subject);

		this.logger.debug('Token introspected successfully', { subject: subjectStr });

		// `resolve` serves a cached subject without re-introspecting, so the entry must
		// never outlive the token itself.
		const ttl =
			introspectionData.exp === undefined
				? undefined
				: Math.min(Math.max(introspectionData.exp * 1000 - Date.now(), 0), MAX_TOKEN_CACHE_TIMEOUT);

		return { subject: subjectStr, ttl };
	}
}
