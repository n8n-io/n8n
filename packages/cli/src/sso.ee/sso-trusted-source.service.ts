import type { OidcConfigDto, SamlPreferences } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { AuthError, UserError } from '@n8n/errors';
import {
	SSO_LOGIN_SURFACE,
	SSO_OIDC_TRUSTED_SOURCE_ID,
	SSO_SAML_TRUSTED_SOURCE_ID,
	type TrustedSource,
	type TrustedSourceConfigInput,
} from '@n8n/inbound-auth';
import type { JwtPayload } from 'jsonwebtoken';

import { Oauth2BearerDriver } from '@/modules/inbound-auth-core/oauth2-bearer.driver';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import {
	TrustedSourceDbStore,
	type UpsertSystemSourceOutcome,
} from '@/modules/inbound-auth-core/trusted-source.store';

/** The OIDC settings as the SSO page and the OIDC module see them. */
export type OidcSettings = OidcConfigDto;

/** The login callback arrived while the login has no usable trusted source: it is refused with 401. */
export class SsoLoginDisabledError extends AuthError {}

/** Another trusted source holds the provider's issuer or the built-in name, so the settings have no row. */
export class SsoSourceConflictError extends UserError {
	constructor(protocol: 'OIDC' | 'SAML') {
		super(
			`Cannot store the ${protocol} settings: another trusted source already holds this issuer or name`,
		);
	}
}

/** The SSO login links users by email, as it does today; nothing is provisioned from here. */
const SSO_IDENTITY = { subject: 'binding', linkByEmail: 'verified-only' } as const;

/** A SAML row needs a unique issuer before its metadata names one. */
const SAML_ISSUER_UNSET = 'urn:n8n:sso:saml:unset';

/** A login that fails on the keys may fetch them again, but not more often than this. */
const KEY_REFRESH_MIN_INTERVAL_MS = 60_000;

/** The failures a fresh JWKS can fix: a key the source does not know, or one it knew under that id. */
const isKeyFailure = (error: unknown): boolean =>
	error instanceof Error &&
	/invalid signature|public key not found|secret or public key callback/i.test(error.message);

/**
 * The issuer a discovery URL implies: OpenID Connect appends `/.well-known/openid-configuration`
 * to it, RFC 8414 inserts `/.well-known/oauth-authorization-server` after the host. Used when
 * the provider itself cannot be asked.
 */
export function issuerFromDiscoveryUrl(discoveryUrl: string): string {
	const url = new URL(discoveryUrl);
	const path = url.pathname;
	const oidc = '/.well-known/openid-configuration';
	if (path.endsWith(oidc)) return `${url.origin}${path.slice(0, -oidc.length)}`;
	const oauth2 = '/.well-known/oauth-authorization-server';
	const index = path.indexOf(oauth2);
	if (index >= 0) {
		return `${url.origin}${path.slice(0, index)}${path.slice(index + oauth2.length)}`;
	}
	return `${url.origin}${path.replace(/\/$/, '')}`;
}

const DEFAULT_SAML_SIGNATURE_CONFIG = {
	prefix: 'ds',
	location: { reference: '/samlp:Response/saml:Issuer', action: 'after' as const },
};

function fromOidcSettings(settings: OidcSettings): TrustedSourceConfigInput {
	return {
		version: 2,
		authentication: {
			type: 'oauth2',
			discovery: { mode: 'manual', metadataUrl: settings.discoveryEndpoint },
			keys: { kind: 'jwks-uri' },
			// The login verifies ID tokens, which carry `typ: JWT` or no type header at all.
			allowedTokenTypes: ['JWT', 'at+jwt', 'application/at+jwt'],
			client: {
				kind: 'registered',
				clientId: settings.clientId,
				clientSecret: settings.clientSecret || undefined,
			},
		},
		surfaces: { [SSO_LOGIN_SURFACE]: { audiences: [settings.clientId] } },
		identity: SSO_IDENTITY,
		login: {
			enabled: settings.loginEnabled,
			emailVerifiedRequired: settings.emailVerifiedRequired,
			oidc: {
				prompt: settings.prompt,
				acrValues: settings.authenticationContextClassReference,
				additionalScopes: settings.additionalScopes,
				rpInitiatedLogoutEnabled: settings.rpInitiatedLogoutEnabled,
			},
		},
	};
}

function toOidcSettings(source: TrustedSource): OidcSettings | undefined {
	const { authentication, login } = source.config;
	if (
		authentication.type !== 'oauth2' ||
		authentication.client?.kind !== 'registered' ||
		authentication.discovery.mode !== 'manual' ||
		!authentication.discovery.metadataUrl
	) {
		return undefined;
	}
	return {
		clientId: authentication.client.clientId,
		clientSecret: authentication.client.clientSecret ?? '',
		discoveryEndpoint: authentication.discovery.metadataUrl,
		loginEnabled: login?.enabled ?? false,
		prompt: login?.oidc?.prompt ?? 'select_account',
		authenticationContextClassReference: login?.oidc?.acrValues ?? [],
		additionalScopes: login?.oidc?.additionalScopes ?? '',
		emailVerifiedRequired: login?.emailVerifiedRequired,
		rpInitiatedLogoutEnabled: login?.oidc?.rpInitiatedLogoutEnabled ?? false,
	};
}

function fromSamlSettings(prefs: SamlPreferences): TrustedSourceConfigInput {
	return {
		version: 2,
		authentication: {
			type: 'saml',
			metadata: prefs.metadata ?? '',
			metadataUrl: prefs.metadataUrl || undefined,
			loginBinding: prefs.loginBinding,
			acsBinding: prefs.acsBinding,
			authnRequestsSigned: prefs.authnRequestsSigned,
			wantAssertionsSigned: prefs.wantAssertionsSigned,
			wantMessageSigned: prefs.wantMessageSigned,
			signatureConfig: prefs.signatureConfig,
		},
		surfaces: { [SSO_LOGIN_SURFACE]: {} },
		identity: SSO_IDENTITY,
		login: {
			enabled: prefs.loginEnabled ?? false,
			emailVerifiedRequired: prefs.emailVerifiedRequired,
			saml: {
				label: prefs.loginLabel ?? 'SAML',
				ignoreSSL: prefs.ignoreSSL,
				relayState: prefs.relayState,
				mapping: prefs.mapping,
				signingPrivateKey: prefs.signingPrivateKey || undefined,
				signingCertificate: prefs.signingCertificate || undefined,
			},
		},
	};
}

function toSamlSettings(source: TrustedSource): SamlPreferences | undefined {
	const { authentication, login } = source.config;
	if (authentication.type !== 'saml') return undefined;
	return {
		mapping: login?.saml?.mapping,
		metadata: authentication.metadata,
		metadataUrl: authentication.metadataUrl ?? '',
		ignoreSSL: login?.saml?.ignoreSSL ?? false,
		loginBinding: authentication.loginBinding,
		loginEnabled: login?.enabled ?? false,
		loginLabel: login?.saml?.label ?? 'SAML',
		authnRequestsSigned: authentication.authnRequestsSigned,
		wantAssertionsSigned: authentication.wantAssertionsSigned,
		wantMessageSigned: authentication.wantMessageSigned,
		emailVerifiedRequired: login?.emailVerifiedRequired,
		signingPrivateKey: login?.saml?.signingPrivateKey,
		signingCertificate: login?.saml?.signingCertificate,
		acsBinding: authentication.acsBinding,
		signatureConfig: authentication.signatureConfig ?? DEFAULT_SAML_SIGNATURE_CONFIG,
		relayState: login?.saml?.relayState ?? '',
	};
}

/**
 * The SSO login settings live in two built-in trusted sources, `sso-oidc` and `sso-saml`: the
 * SAML and OIDC modules read and write them here, and the login runs against them. No source,
 * or a source with the login switched off, means no login.
 */
@Service()
export class SsoTrustedSourceService {
	constructor(
		private readonly store: TrustedSourceDbStore,
		private readonly discovery: TrustedSourceDiscoveryService,
		private readonly bearerDriver: Oauth2BearerDriver,
		private readonly logger: Logger,
	) {}

	async loadOidcSettings(): Promise<OidcSettings | undefined> {
		const source = await this.store.getById(SSO_OIDC_TRUSTED_SOURCE_ID);
		return source ? toOidcSettings(source) : undefined;
	}

	/**
	 * Writes the settings into the `sso-oidc` source; a changed provider has its keys fetched
	 * again. Without `issuer`, the row keeps the one it has, or takes the discovery URL's base.
	 */
	async saveOidcSettings(settings: OidcSettings, issuer?: string): Promise<void> {
		issuer ??=
			(await this.store.getById(SSO_OIDC_TRUSTED_SOURCE_ID))?.issuer ??
			issuerFromDiscoveryUrl(settings.discoveryEndpoint);
		const result = await this.store.upsertSystemSource({
			id: SSO_OIDC_TRUSTED_SOURCE_ID,
			name: 'SSO (OIDC)',
			issuer,
			config: fromOidcSettings(settings),
		});
		this.assertWritten(result, 'OIDC');
		this.logger.info('OIDC settings stored in the built-in trusted source', {
			id: SSO_OIDC_TRUSTED_SOURCE_ID,
			issuer,
			outcome: result.outcome,
		});
		if (result.rediscover) await this.refresh(SSO_OIDC_TRUSTED_SOURCE_ID);
	}

	async removeOidcSource(): Promise<void> {
		if (await this.store.removeSystemSource(SSO_OIDC_TRUSTED_SOURCE_ID)) {
			this.logger.info('Removed the built-in OIDC trusted source', {
				id: SSO_OIDC_TRUSTED_SOURCE_ID,
			});
		}
	}

	/** The source is the authority for the login: without it, or with the login off, the callback is refused. */
	async requireOidcSource(): Promise<TrustedSource> {
		const source = await this.store.getById(SSO_OIDC_TRUSTED_SOURCE_ID);
		if (
			!source ||
			source.config.authentication.type !== 'oauth2' ||
			source.config.login?.enabled !== true
		) {
			throw new SsoLoginDisabledError('OIDC login is not enabled');
		}
		return source;
	}

	async loadSamlSettings(): Promise<SamlPreferences | undefined> {
		const source = await this.store.getById(SSO_SAML_TRUSTED_SOURCE_ID);
		return source ? toSamlSettings(source) : undefined;
	}

	/** Writes the settings into the `sso-saml` source. Nothing to discover: the metadata is stored. */
	async saveSamlSettings(
		prefs: SamlPreferences,
		entityId: string | undefined,
	): Promise<SamlPreferences> {
		const issuer = entityId ?? SAML_ISSUER_UNSET;
		const result = await this.store.upsertSystemSource({
			id: SSO_SAML_TRUSTED_SOURCE_ID,
			name: 'SSO (SAML)',
			issuer,
			config: fromSamlSettings(prefs),
		});
		this.assertWritten(result, 'SAML');
		this.logger.info('SAML settings stored in the built-in trusted source', {
			id: SSO_SAML_TRUSTED_SOURCE_ID,
			issuer,
			outcome: result.outcome,
		});
		return (await this.loadSamlSettings()) ?? prefs;
	}

	async removeSamlSource(): Promise<void> {
		if (await this.store.removeSystemSource(SSO_SAML_TRUSTED_SOURCE_ID)) {
			this.logger.info('Removed the built-in SAML trusted source', {
				id: SSO_SAML_TRUSTED_SOURCE_ID,
			});
		}
	}

	/** The source the SAML login is checked against: present, switched on, and holding metadata. */
	async requireSamlSource(): Promise<TrustedSource> {
		const source = await this.store.getById(SSO_SAML_TRUSTED_SOURCE_ID);
		if (
			!source ||
			source.config.authentication.type !== 'saml' ||
			source.config.login?.enabled !== true ||
			!source.config.authentication.metadata
		) {
			throw new SsoLoginDisabledError('SAML login is not enabled');
		}
		return source;
	}

	/**
	 * Verifies the ID token the way the inbound pipeline verifies a bearer token: with the keys
	 * discovery fetched for the source, the source's issuer and the client it registered. The
	 * nonce ties the token to the login that asked for it. A provider that rotated its keys since
	 * the last discovery gets one fresh fetch, at most once a minute, before the login is refused.
	 */
	async verifyIdToken(
		source: TrustedSource,
		idToken: string | undefined,
		expected: { clientId: string; nonce: string },
	): Promise<JwtPayload> {
		if (!idToken) throw new AuthError('OIDC login failed: the provider returned no ID token');

		let payload: JwtPayload;
		try {
			payload = await this.verifyWithStoredKeys(await this.withKeys(source), idToken, expected);
		} catch (error) {
			if (!isKeyFailure(error) || !(await this.refreshKeys(source.id)))
				throw this.refusal(source, error);
			const fresh = (await this.store.getById(source.id)) ?? source;
			try {
				payload = await this.verifyWithStoredKeys(await this.withKeys(fresh), idToken, expected);
			} catch (retryError) {
				throw this.refusal(source, retryError);
			}
		}

		if (payload.nonce !== expected.nonce) throw new AuthError('OIDC login failed: nonce mismatch');
		this.logger.debug('OIDC login verified through the built-in trusted source', {
			id: source.id,
			issuer: source.issuer,
		});
		return payload;
	}

	private async verifyWithStoredKeys(
		source: TrustedSource,
		idToken: string,
		expected: { clientId: string },
	): Promise<JwtPayload> {
		const token = await this.bearerDriver.verifyAgainstSource(idToken, source, {
			audience: expected.clientId,
		});
		return typeof token.payload === 'object' && token.payload !== null ? token.payload : {};
	}

	private refusal(source: TrustedSource, error: unknown): AuthError {
		const detail = error instanceof Error ? error.message : String(error);
		this.logger.warn('OIDC login refused: the ID token failed the trusted-source check', {
			id: source.id,
			detail,
		});
		return new AuthError(`OIDC login failed: ${detail}`);
	}

	private readonly keysRefreshedAt = new Map<string, number>();

	/** One fetch per source per minute: a flood of bad callbacks must not become a flood of fetches. */
	private async refreshKeys(id: string): Promise<boolean> {
		const now = Date.now();
		const last = this.keysRefreshedAt.get(id) ?? 0;
		if (now - last < KEY_REFRESH_MIN_INTERVAL_MS) return false;
		this.keysRefreshedAt.set(id, now);
		this.logger.info('OIDC login hit an unknown signing key: fetching the provider keys again', {
			id,
		});
		await this.refresh(id);
		return true;
	}

	private assertWritten(result: UpsertSystemSourceOutcome, protocol: 'OIDC' | 'SAML'): void {
		if (result.outcome === 'conflict') throw new SsoSourceConflictError(protocol);
	}

	/** Discovery never throws for one source; a failed run leaves the status for the next login to retry. */
	private async refresh(id: string): Promise<void> {
		try {
			await this.discovery.refresh(id);
		} catch (error) {
			this.logger.warn('Could not fetch the keys of the built-in trusted source', { id, error });
		}
	}

	/** The keys come from discovery; a source that has none yet is refreshed once. */
	private async withKeys(source: TrustedSource): Promise<TrustedSource> {
		const hasKeys = (candidate: TrustedSource | undefined) =>
			candidate?.metadata?.documents.some((document) => document.kind === 'jwks') ?? false;
		if (hasKeys(source)) return source;
		await this.discovery.refresh(source.id);
		const fresh = await this.store.getById(source.id);
		if (!fresh || !hasKeys(fresh)) {
			throw new AuthError('OIDC login failed: the provider keys are not available yet');
		}
		return fresh;
	}
}
