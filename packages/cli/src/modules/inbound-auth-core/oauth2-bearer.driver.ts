import { Service } from '@n8n/di';
import {
	AuthenticationDriver,
	LocalAuthorizationServer,
	Reject,
	TrustedSourceStore,
	redirectLoginClientOf,
	ssoClientOf,
	type AdvertisedResource,
	type Extracted,
	type Result,
	type TrustedSource,
	type Verified,
} from '@n8n/inbound-auth';
import { decode, verify as verifyJwt, type Algorithm, type Jwt } from 'jsonwebtoken';

import { Logger } from '@n8n/backend-common';
import { getPublicKeyFromJwk } from './key.utils';

type JwtFailure = { name: string; message: string };
const isJwtFailure = (error: unknown): error is JwtFailure =>
	typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string';

/** `aud` is attacker-controlled: keep a string or the string elements of an array, drop any other shape. */
const normalizeAudiences = (aud: unknown): string[] => {
	if (typeof aud === 'string') return [aud];
	if (Array.isArray(aud)) return aud.filter((entry): entry is string => typeof entry === 'string');
	return [];
};

/** Verifies `Authorization: Bearer` JWTs against the JWKS discovered for an oauth2 source. */
@Service()
export class Oauth2BearerDriver extends AuthenticationDriver {
	readonly credentialKind = 'bearer' as const;

	readonly sourceTypes: Array<TrustedSource['type']> = ['oauth2'];

	private readonly logger: Logger;

	constructor(
		private readonly store: TrustedSourceStore,
		private readonly localServer: LocalAuthorizationServer,
		logger: Logger,
	) {
		super();
		this.logger = logger.scoped('inbound-auth');
	}

	async selectSource(extracted: Extracted): Promise<TrustedSource | undefined> {
		let issuer: string | undefined;
		try {
			const decoded = decode(extracted.credential.token);
			// The payload is attacker-controlled, so `iss` can be any JSON value at runtime.
			issuer =
				typeof decoded === 'object' && decoded !== null && typeof decoded.iss === 'string'
					? decoded.iss
					: undefined;
		} catch (error) {
			this.logger.warn('Failed to decode JWT', { error });
		}
		return issuer ? await this.store.getByIssuer(issuer) : undefined;
	}

	private reject(error: unknown): Reject {
		if (!isJwtFailure(error)) return { ok: false, reason: 'signature-invalid' };
		switch (error.name) {
			case 'TokenExpiredError':
				return { ok: false, reason: 'expired', detail: error.message };
			case 'JsonWebTokenError':
				if (error.message === 'jwt must be provided')
					return { ok: false, reason: 'not-an-access-token' };
				if (error.message.startsWith('jwt audience invalid'))
					return { ok: false, reason: 'audience-mismatch', detail: error.message };
				return { ok: false, reason: 'signature-invalid', detail: error.message };
			case 'NotBeforeError':
				return { ok: false, reason: 'expired', detail: error.message };
			default:
				return { ok: false, reason: 'signature-invalid', detail: error.name };
		}
	}

	async verify(extracted: Extracted, source: TrustedSource): Promise<Result<Verified>> {
		const { authentication } = source.config;
		if (authentication.type !== 'oauth2') {
			return { ok: false, reason: 'source-unusable', detail: 'Not an OAuth2 source' };
		}

		const jwks = source.metadata?.documents.find((doc) => doc.kind === 'jwks');

		if (!jwks) {
			return {
				ok: false,
				reason: 'source-unusable',
				detail: 'JWKS document not found',
			};
		}

		// A source with an OIDC login accepts ID tokens for n8n's own clients: their `aud` is the
		// client id. That covers the SSO client and the client a trigger's browser sign-in uses.
		const n8nClientIds = new Set<string>();
		if (source.config.login?.oidc) {
			const ssoClientId = ssoClientOf(source.config)?.clientId;
			if (ssoClientId) n8nClientIds.add(ssoClientId);
			const redirectClient = redirectLoginClientOf(source.config);
			if (redirectClient?.kind === 'registered') n8nClientIds.add(redirectClient.clientId);
		}
		const allowedAudiences = [
			...(source.config.surfaces[extracted.surface]?.audiences ??
				extracted.resource.acceptedAudiences),
			...n8nClientIds,
		];

		let token: Jwt;
		try {
			token = await new Promise((resolve, reject) => {
				verifyJwt(
					extracted.credential.token,
					(header, keyCallback) => {
						if (!header.kid) {
							return keyCallback(new Error('Missing kid in JWT header'));
						}
						const key = getPublicKeyFromJwk(jwks.keys, header.kid);
						if (!key) {
							return keyCallback(new Error('Public key not found for the given kid'));
						}
						keyCallback(null, key);
					},
					{
						issuer: source.issuer,
						algorithms: authentication.algorithms,
						clockTolerance: authentication.clockSkewSeconds,
						complete: true,
					},
					(jwtError, decoded) => {
						if (jwtError) {
							reject(jwtError);
						} else {
							if (!decoded) {
								reject(new Error('Decoded JWT is undefined'));
								return;
							}
							resolve(decoded);
						}
					},
				);
			});
		} catch (error) {
			return this.reject(error);
		}

		// RFC 7519 §5.1 makes `typ` optional; an absent one means a plain JWT.
		const typ = token.header.typ ?? 'JWT';
		const allowedTokenTypes = authentication.allowedTokenTypes;
		if (!allowedTokenTypes.includes(typ)) {
			return { ok: false, reason: 'not-an-access-token' };
		}

		const payload =
			typeof token.payload === 'object' && token.payload !== null ? token.payload : {};

		const { exp, iat } = payload;
		if (typeof exp !== 'number' || typeof iat !== 'number') return { ok: false, reason: 'expired' };
		const max = authentication.maxTokenLifetimeSeconds;
		if (exp - iat > max)
			return {
				ok: false,
				reason: 'expired',
				detail: `lifetime ${exp - iat}s exceeds the source maximum of ${max}s`,
			};

		if (iat > Math.floor(Date.now() / 1000) + authentication.clockSkewSeconds) {
			return { ok: false, reason: 'expired', detail: 'Token is not yet valid' };
		}

		const tokenAudiences = normalizeAudiences(payload.aud);

		if (!tokenAudiences.some((aud) => allowedAudiences.includes(aud))) {
			return {
				ok: false,
				reason: 'audience-mismatch',
				detail: 'JWT audience is not allowed',
			};
		}

		// The local server forgets a revoked token while its JWT still verifies until `exp`.
		if (
			authentication.keys.kind === 'local-keystore' &&
			!(await this.localServer.isAccessTokenActive(extracted.credential.token))
		) {
			return { ok: false, reason: 'revoked' };
		}

		const {
			credential,
			request: { headers: _headers, ...request },
			...rest
		} = extracted;
		return {
			ok: true,
			value: {
				...rest,
				request,
				credentialKind: credential.kind,
				source,
				claims: payload,
				expiresAt: new Date(exp * 1000),
			},
		};
	}

	/**
	 * Verifies a JWT against `source` for a caller outside the pipeline: the SSO login verifies the
	 * provider's ID token this way. Throws when the source has no keys or the token fails the
	 * signature, issuer, algorithm, lifetime or audience check. An ID token from a provider with
	 * one key may carry no `kid`; that key is used then.
	 */
	async verifyAgainstSource(
		token: string,
		source: TrustedSource,
		options: { audience: string },
	): Promise<Jwt> {
		const { authentication } = source.config;
		if (authentication.type !== 'oauth2') throw new Error('Not an OAuth2 source');
		const jwks = source.metadata?.documents.find((doc) => doc.kind === 'jwks');
		if (!jwks) throw new Error('JWKS document not found');
		const keys = jwks.keys;
		const algorithms: Algorithm[] = authentication.algorithms;
		return await new Promise((resolve, reject) => {
			verifyJwt(
				token,
				(header, keyCallback) => {
					const kid = header.kid ?? (keys.length === 1 ? keys[0]?.kid : undefined);
					if (!kid) return keyCallback(new Error('Missing kid in JWT header'));
					const key = getPublicKeyFromJwk(keys, kid);
					if (!key) return keyCallback(new Error('Public key not found for the given kid'));
					keyCallback(null, key);
				},
				{
					issuer: source.issuer,
					audience: options.audience,
					algorithms,
					clockTolerance: authentication.clockSkewSeconds,
					complete: true,
				},
				(jwtError, decoded) => {
					if (jwtError) reject(jwtError);
					else if (!decoded) reject(new Error('Decoded JWT is undefined'));
					else resolve(decoded);
				},
			);
		});
	}

	advertise(
		resource: AdvertisedResource,
		sources: TrustedSource[],
	): { authorizationServers?: string[]; challenge?: string } {
		try {
			const url = new URL(resource.resource.url);

			const path = url.pathname === '/' ? '' : url.pathname;
			return {
				authorizationServers: sources.filter((s) => s.type === 'oauth2').map((s) => s.issuer),
				// The query selects among resources sharing a path (a webhook's `?method=`), so it stays.
				challenge: `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource${path}${url.search}"`,
			};
		} catch (error) {
			this.logger.warn('Failed to advertise resource', { error });
			return {};
		}
	}
}
