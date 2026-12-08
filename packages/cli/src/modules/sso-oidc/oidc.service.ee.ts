import { OidcConfigDto } from '@n8n/api-types';
import { isEnvFeatureEnabled, Logger, ModuleRegistry } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { GlobalConfig } from '@n8n/config';
import {
	AuthIdentity,
	AuthIdentityRepository,
	type AuthProviderType,
	isPerson,
	isValidEmail,
	GLOBAL_MEMBER_ROLE,
	isUniqueConstraintError,
	type Person,
	PersonRepository,
	SettingsRepository,
	TransactionRunner,
	UserRepository,
} from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { randomUUID } from 'crypto';
import { Cipher, InstanceSettings } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import type * as openidClientTypes from 'openid-client';
import { inspect } from 'util';

import { AuthError, BadRequestError, ForbiddenError, UserError } from '@n8n/errors';
import type { TrustedSource } from '@n8n/inbound-auth';
import { Oauth2BearerDriver } from '@/modules/inbound-auth-core/oauth2-bearer.driver';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import {
	SsoTrustedSourceConflictError,
	TrustedSourceDbStore,
	type SsoSourceWrite,
} from '@/modules/inbound-auth-core/trusted-source.store';
import { buildOidcClaimsContext } from '@/modules/provisioning.ee/claims-context.builder';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { JwtService, UrlService } from '@n8n/backend-services';
import {
	applyAuthenticationMethod,
	assertAuthenticationMethodCanBeEnabled,
	emitSsoLoginDisabled,
	getCurrentAuthenticationMethod,
	isOidcCurrentAuthenticationMethod,
	reloadAuthenticationMethod,
	saveAuthenticationMethod,
	setCurrentAuthenticationMethod,
} from '@/sso.ee/sso-helpers';

import {
	OIDC_CLIENT_SECRET_REDACTED_VALUE,
	OIDC_PREFERENCES_DB_KEY,
	OIDC_TRUSTED_SOURCE_NAME,
} from './constants';
import { fromOidcSettings, toOidcSettings } from './oidc-trusted-source';

const DEFAULT_OIDC_CONFIG: OidcConfigDto = {
	clientId: '',
	clientSecret: '',
	discoveryEndpoint: '',
	loginEnabled: false,
	prompt: 'select_account',
	authenticationContextClassReference: [],
	additionalScopes: '',
	rpInitiatedLogoutEnabled: false,
};

type OidcRuntimeConfig = Pick<
	OidcConfigDto,
	| 'clientId'
	| 'clientSecret'
	| 'loginEnabled'
	| 'prompt'
	| 'authenticationContextClassReference'
	| 'additionalScopes'
	| 'emailVerifiedRequired'
	| 'rpInitiatedLogoutEnabled'
> & {
	discoveryEndpoint: URL;
};

const DEFAULT_OIDC_RUNTIME_CONFIG: OidcRuntimeConfig = {
	...DEFAULT_OIDC_CONFIG,
	discoveryEndpoint: new URL('http://n8n.io/not-set'),
};

const NO_SOURCE_CLIENT_MESSAGE = 'The trusted source has no OAuth client. Add one on its page.';

/** The login callback arrived while the login has no usable trusted source: answered with 401. */
export class SsoLoginDisabledError extends AuthError {}

/** A login that fails on the keys may fetch them again, but not more often than this. */
const KEY_REFRESH_MIN_INTERVAL_MS = 60_000;

/** The failures a fresh JWKS can fix: a key the source does not know, or one it knew under that id. */
const isKeyFailure = (error: unknown): boolean =>
	error instanceof Error &&
	/invalid signature|public key not found|secret or public key callback/i.test(error.message);

/**
 * Serialises arbitrary error causes for logging. `util.inspect` is circular-ref
 * safe, so values like `fetch` `Response` objects carried on `oauth4webapi`
 * errors get fully rendered instead of swallowed by `JSON.stringify`.
 * `breakLength: 120` keeps individual log lines within typical shipper limits.
 */
function safeStringify(value: unknown): string {
	try {
		return inspect(value, { depth: 3, breakLength: 120 });
	} catch {
		try {
			return Object.prototype.toString.call(value);
		} catch {
			return '[unserializable]';
		}
	}
}

@Service()
export class OidcService {
	private oidcConfig: OidcRuntimeConfig = DEFAULT_OIDC_RUNTIME_CONFIG;

	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	private openidClient: typeof import('openid-client');

	constructor(
		private readonly settingsRepository: SettingsRepository,
		private readonly authIdentityRepository: AuthIdentityRepository,
		private readonly urlService: UrlService,
		private readonly globalConfig: GlobalConfig,
		private readonly userRepository: UserRepository,
		private readonly cipher: Cipher,
		private readonly logger: Logger,
		private readonly jwtService: JwtService,
		private readonly instanceSettings: InstanceSettings,
		private readonly provisioningService: ProvisioningService,
		private readonly outboundHttp: OutboundHttp,
		private readonly personRepository: PersonRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	async init() {
		const fromDatabase = await this.loadConfigurationFromDatabase(true);
		this.oidcConfig = fromDatabase ?? DEFAULT_OIDC_RUNTIME_CONFIG;
		this.logger.debug(`OIDC login is ${this.oidcConfig.loginEnabled ? 'enabled' : 'disabled'}.`);
		if (fromDatabase) await this.copySettingsToTrustedSource(fromDatabase);
		await this.setOidcLoginEnabled(this.oidcConfig.loginEnabled);
		if (this.oidcConfig.loginEnabled) {
			await this.loadOpenIdClient();
		}
	}

	private async loadOpenIdClient() {
		if (!this.openidClient) {
			this.openidClient = await import('openid-client');
		}
	}

	getCallbackUrl(): string {
		return `${this.urlService.getInstanceBaseUrl()}/${this.globalConfig.endpoints.rest}/sso/oidc/callback`;
	}

	getRedactedConfig(): OidcConfigDto {
		return {
			...this.oidcConfig,
			discoveryEndpoint: this.oidcConfig.discoveryEndpoint.toString(),
			// Empty means the login uses the trusted source's client: nothing to redact.
			clientSecret: this.oidcConfig.clientSecret ? OIDC_CLIENT_SECRET_REDACTED_VALUE : '',
		};
	}

	/**
	 * The signed state also carries the in-app destination the user asked for
	 * before the login, so the callback can send them there instead of `/`.
	 */
	generateState(testMode = false, redirectUrl?: string) {
		const state = `n8n_state:${randomUUID()}`;
		const payload: Record<string, unknown> = { state };
		if (testMode) {
			payload.testMode = true;
		}
		if (redirectUrl && redirectUrl !== '/') {
			payload.redirectUrl = redirectUrl;
		}
		return {
			signed: this.jwtService.sign('oidcState', payload, { expiresIn: '15m' }),
			plaintext: state,
		};
	}

	verifyState(signedState: string): { state: string; testMode?: boolean; redirectUrl?: string } {
		let state: string;
		let testMode: boolean | undefined;
		let redirectUrl: unknown;
		try {
			const decodedState = this.jwtService.verify('oidcState', signedState);
			state = decodedState?.state;
			testMode = decodedState?.testMode;
			redirectUrl = decodedState?.redirectUrl;
		} catch (error) {
			this.logger.error('Failed to verify state', { error });
			throw new BadRequestError('Invalid state');
		}

		if (typeof state !== 'string') {
			this.logger.error('Provided state has an invalid format');
			throw new BadRequestError('Invalid state');
		}

		const splitState = state.split(':');

		if (splitState.length !== 2 || splitState[0] !== 'n8n_state') {
			this.logger.error('Provided state is missing the well-known prefix');
			throw new BadRequestError('Invalid state');
		}

		if (
			!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-5][0-9a-f]{3}-[089ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
				splitState[1],
			)
		) {
			this.logger.error('Provided state is not formatted correctly');
			throw new BadRequestError('Invalid state');
		}
		return {
			state,
			testMode,
			...(typeof redirectUrl === 'string' && { redirectUrl }),
		};
	}

	generateNonce() {
		const nonce = `n8n_nonce:${randomUUID()}`;
		return {
			signed: this.jwtService.sign('oidcNonce', { nonce }, { expiresIn: '15m' }),
			plaintext: nonce,
		};
	}

	verifyNonce(signedNonce: string) {
		let nonce: string;
		try {
			const decodedNonce = this.jwtService.verify('oidcNonce', signedNonce);
			nonce = decodedNonce?.nonce;
		} catch (error) {
			this.logger.error('Failed to verify nonce', { error });
			throw new BadRequestError('Invalid nonce');
		}

		if (typeof nonce !== 'string') {
			this.logger.error('Provided nonce has an invalid format');
			throw new BadRequestError('Invalid nonce');
		}

		const splitNonce = nonce.split(':');

		if (splitNonce.length !== 2 || splitNonce[0] !== 'n8n_nonce') {
			this.logger.error('Provided nonce is missing the well-known prefix');
			throw new BadRequestError('Invalid nonce');
		}

		if (
			!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-5][0-9a-f]{3}-[089ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
				splitNonce[1],
			)
		) {
			this.logger.error('Provided nonce is not formatted correctly');
			throw new BadRequestError('Invalid nonce');
		}
		return nonce;
	}

	assertOidcLoginEnabled(): void {
		// With the source as the authority, `resolveLoginConfig` has checked its `login.enabled`.
		const enabled = this.sourceStore() ? true : this.oidcConfig.loginEnabled;
		if (!enabled || !isOidcCurrentAuthenticationMethod()) {
			throw new ForbiddenError('OIDC login is not enabled');
		}
	}

	/** The store, when the trusted source that holds `login.oidc` is the authority for the login. */
	private sourceStore(): TrustedSourceDbStore | undefined {
		if (!isEnvFeatureEnabled('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE')) return undefined;
		if (!this.moduleRegistry.isActive('inbound-auth-core')) return undefined;
		return Container.get(TrustedSourceDbStore);
	}

	private async findOidcSource(store: TrustedSourceDbStore): Promise<TrustedSource | undefined> {
		return (await store.listAll()).find((source) => source.config.login?.oidc !== undefined);
	}

	/** The OIDC config the login runs on: the source's when the flag is on, else the settings row's. */
	private async resolveConfig(): Promise<{
		config: OidcRuntimeConfig;
		source?: TrustedSource;
	}> {
		const store = this.sourceStore();
		if (!store) return { config: this.oidcConfig };
		const source = await this.findOidcSource(store);
		const settings = source ? toOidcSettings(source.config) : undefined;
		if (!source || !settings) {
			throw new SsoLoginDisabledError('OIDC login is not enabled');
		}
		if (!settings.clientId) {
			throw new SsoLoginDisabledError(NO_SOURCE_CLIENT_MESSAGE);
		}
		return {
			config: { ...settings, discoveryEndpoint: new URL(settings.discoveryEndpoint) },
			source,
		};
	}

	private async resolveLoginConfig() {
		const resolved = await this.resolveConfig();
		if (resolved.source && !resolved.config.loginEnabled) {
			throw new SsoLoginDisabledError('OIDC login is not enabled');
		}
		this.assertOidcLoginEnabled();
		return resolved;
	}

	async generateLoginUrl(
		redirectUrl?: string,
	): Promise<{ url: URL; state: string; nonce: string }> {
		const { config } = await this.resolveLoginConfig();
		await this.loadOpenIdClient();
		const configuration = await this.getOidcConfiguration(config);

		const state = this.generateState(false, redirectUrl);
		const nonce = this.generateNonce();

		const prompt = config.prompt;
		const authenticationContextClassReference = config.authenticationContextClassReference;

		const provisioningConfig = await this.provisioningService.getConfig();
		const provisioningEnabled =
			provisioningConfig.scopesProvisionInstanceRole ||
			provisioningConfig.scopesProvisionProjectRoles;

		// Include the custom n8n scope if provisioning is enabled
		const baseScope = provisioningEnabled
			? `openid email profile ${provisioningConfig.scopesName}`
			: 'openid email profile';

		const additionalScopes = config.additionalScopes.trim();
		const scope = additionalScopes ? `${baseScope} ${additionalScopes}` : baseScope;

		const authorizationURL = this.openidClient.buildAuthorizationUrl(configuration, {
			redirect_uri: this.getCallbackUrl(),
			response_type: 'code',
			scope,
			prompt,
			state: state.plaintext,
			nonce: nonce.plaintext,
			...(authenticationContextClassReference.length > 0 && {
				acr_values: authenticationContextClassReference.join(' '),
			}),
		});

		return { url: authorizationURL, state: state.signed, nonce: nonce.signed };
	}

	/**
	 * Completes the authorization code flow and resolves the n8n user. Also
	 * returns the raw ID token so the controller can persist it for OIDC
	 * RP-Initiated Logout (`id_token_hint`).
	 */
	async loginUser(
		callbackUrl: URL,
		storedState: string,
		storedNonce: string,
	): Promise<{ user: Person; idToken?: string }> {
		const { config, source } = await this.resolveLoginConfig();
		await this.loadOpenIdClient();
		const configuration = await this.getOidcConfiguration(config);

		const { state: expectedState } = this.verifyState(storedState);
		const expectedNonce = this.verifyNonce(storedNonce);

		let tokens;
		try {
			tokens = await this.openidClient.authorizationCodeGrant(configuration, callbackUrl, {
				expectedState,
				expectedNonce,
			});
		} catch (error) {
			this.logTokenExchangeError(error);
			throw new BadRequestError('Invalid authorization code');
		}

		let claims;
		try {
			claims = tokens.claims();
		} catch (error) {
			this.logger.error('Failed to extract claims from tokens', { error });
			throw new BadRequestError('Invalid token');
		}

		if (!claims) {
			throw new ForbiddenError('No claims found in the OIDC token');
		}

		// After openid-client's own checks, the trusted source verifies the ID token again.
		if (source) await this.verifyIdTokenWithSource(source, tokens.id_token, config.clientId);

		let userInfo;
		try {
			userInfo = configuration.serverMetadata().userinfo_endpoint
				? await this.openidClient.fetchUserInfo(configuration, tokens.access_token, claims.sub)
				: claims;
		} catch (error) {
			this.logger.error('Failed to fetch user info', { cause: safeStringify(error) });
			throw new BadRequestError('Invalid token');
		}

		if (!userInfo.email) {
			throw new BadRequestError('An email is required');
		}

		if (typeof userInfo.email !== 'string' || !isValidEmail(userInfo.email)) {
			throw new BadRequestError('Invalid email format');
		}
		const email = userInfo.email;

		await this.assertProvisioningLoginAllowed(claims, userInfo);

		const openidUser = await this.authIdentityRepository.findOne({
			where: { providerId: claims.sub, providerType: 'oidc' },
			relations: {
				user: {
					role: true,
				},
			},
		});

		if (openidUser) {
			if (!isPerson(openidUser.user)) {
				throw new ForbiddenError('A service account cannot log in with OIDC');
			}

			await this.applySsoProvisioning(openidUser.user, claims, userInfo);

			return { user: openidUser.user, idToken: tokens.id_token };
		}

		const foundPerson = await this.personRepository.findByEmailWithAuthIdentities(email);

		if (foundPerson) {
			// Linking to an existing account uses the email as the key, so only do it
			// when the IdP says the email is verified.
			this.assertEmailVerified(userInfo.email_verified, config.emailVerifiedRequired);

			this.logger.debug(
				`OIDC login: User with email ${userInfo.email} already exists, linking OIDC identity.`,
			);
			// If the user already exists, we just add the OIDC identity to the user
			const id = this.authIdentityRepository.create({
				providerId: claims.sub,
				providerType: 'oidc',
				userId: foundPerson.id,
			});

			await this.authIdentityRepository.save(id);
			await this.applySsoProvisioning(foundPerson, claims, userInfo);

			return { user: foundPerson, idToken: tokens.id_token };
		}

		const user = await this.userRepository.manager.transaction(async (trx) => {
			const { user: newUser } = await this.personRepository.createPersonWithProject(
				{
					firstName: typeof userInfo.given_name === 'string' ? userInfo.given_name : undefined,
					lastName: typeof userInfo.family_name === 'string' ? userInfo.family_name : undefined,
					email,
					authIdentities: [],
					role: GLOBAL_MEMBER_ROLE,
					password: 'no password set',
				},
				trx,
			);

			await trx.save(
				trx.create(AuthIdentity, {
					providerId: claims.sub,
					providerType: 'oidc',
					userId: newUser.id,
				}),
			);

			return newUser;
		});

		await this.applySsoProvisioning(user, claims, userInfo);

		return { user, idToken: tokens.id_token };
	}

	/**
	 * Encrypts the OIDC ID token with the instance encryption key so it can
	 * be stored in an httpOnly cookie without exposing its claims.
	 */
	async encryptIdToken(idToken: string): Promise<string> {
		return await this.cipher.encryptV2(idToken);
	}

	/**
	 * Decrypts a previously stored OIDC ID token. Returns `undefined` when
	 * the value cannot be decrypted (e.g. tampered cookie or rotated
	 * encryption key), in which case sign-out degrades to a local logout.
	 */
	async decryptIdToken(encryptedIdToken: string): Promise<string | undefined> {
		try {
			const idToken = await this.cipher.decryptV2(encryptedIdToken);
			return idToken === '' ? undefined : idToken;
		} catch (error) {
			this.logger.warn('Failed to decrypt the stored OIDC ID token', {
				cause: safeStringify(error),
			});
			return undefined;
		}
	}

	/**
	 * Builds the OIDC RP-Initiated Logout URL from the provider's discovered
	 * metadata, including the `id_token_hint` required by the specification.
	 * Returns `undefined` when the provider does not advertise an
	 * `end_session_endpoint`, in which case sign-out is local to n8n only.
	 */
	async generateEndSessionUrl(idToken: string): Promise<URL | undefined> {
		// RP-Initiated Logout is opt-in: when disabled, sign-out stays local to n8n.
		const { config } = await this.resolveConfig();
		if (!config.rpInitiatedLogoutEnabled) {
			return undefined;
		}

		await this.loadOpenIdClient();
		const configuration = await this.getOidcConfiguration(config);

		if (!configuration.serverMetadata().end_session_endpoint) {
			this.logger.debug(
				'The OIDC provider does not advertise an end_session_endpoint, skipping RP-initiated logout',
			);
			return undefined;
		}

		return this.openidClient.buildEndSessionUrl(configuration, {
			id_token_hint: idToken,
			post_logout_redirect_uri: `${this.urlService.getInstanceBaseUrl()}/signin`,
		});
	}

	/**
	 * Throws if the email is not verified. By default only an explicit `false` is
	 * rejected; `emailVerifiedRequired` also rejects an absent claim.
	 */
	private assertEmailVerified(emailVerified: unknown, emailVerifiedRequired?: boolean): void {
		const isVerified = emailVerified === true || emailVerified === 'true';
		const isExplicitlyUnverified = emailVerified === false || emailVerified === 'false';

		if (isExplicitlyUnverified || (emailVerifiedRequired && !isVerified)) {
			throw new BadRequestError('Email address is not verified by the identity provider');
		}
	}

	async generateTestLoginUrl(): Promise<{ url: URL; state: string; nonce: string }> {
		await this.loadOpenIdClient();
		const config = await this.loadConfig(true);

		const configuration = await this.createProxyAwareConfiguration(
			config.discoveryEndpoint,
			config.clientId,
			config.clientSecret,
		);

		const state = this.generateState(true);
		const nonce = this.generateNonce();

		const provisioningConfig = await this.provisioningService.getConfig();
		const provisioningEnabled =
			provisioningConfig.scopesProvisionInstanceRole ||
			provisioningConfig.scopesProvisionProjectRoles;

		const baseScope = provisioningEnabled
			? `openid email profile ${provisioningConfig.scopesName}`
			: 'openid email profile';

		const additionalScopes = config.additionalScopes.trim();
		const scope = additionalScopes ? `${baseScope} ${additionalScopes}` : baseScope;

		const authorizationURL = this.openidClient.buildAuthorizationUrl(configuration, {
			redirect_uri: this.getCallbackUrl(),
			response_type: 'code',
			scope,
			prompt: config.prompt,
			state: state.plaintext,
			nonce: nonce.plaintext,
			...(config.authenticationContextClassReference.length > 0 && {
				acr_values: config.authenticationContextClassReference.join(' '),
			}),
		});

		return { url: authorizationURL, state: state.signed, nonce: nonce.signed };
	}

	async processTestCallback(
		callbackUrl: URL,
		storedState: string,
		storedNonce: string,
	): Promise<{ claims: Record<string, unknown>; userInfo: Record<string, unknown> }> {
		await this.loadOpenIdClient();
		const config = await this.loadConfig(true);

		const configuration = await this.createProxyAwareConfiguration(
			config.discoveryEndpoint,
			config.clientId,
			config.clientSecret,
		);

		const { state: expectedState } = this.verifyState(storedState);
		const expectedNonce = this.verifyNonce(storedNonce);

		let tokens;
		try {
			tokens = await this.openidClient.authorizationCodeGrant(configuration, callbackUrl, {
				expectedState,
				expectedNonce,
			});
		} catch (error) {
			this.logTokenExchangeError(error);
			throw new BadRequestError('Invalid authorization code');
		}

		let claims;
		try {
			claims = tokens.claims();
		} catch (error) {
			this.logger.error('Failed to extract claims from tokens', { error });
			throw new BadRequestError('Invalid token');
		}

		if (!claims) {
			throw new ForbiddenError('No claims found in the OIDC token');
		}

		let userInfo;
		try {
			userInfo = configuration.serverMetadata().userinfo_endpoint
				? await this.openidClient.fetchUserInfo(configuration, tokens.access_token, claims.sub)
				: claims;
		} catch (error) {
			this.logger.error('Failed to fetch user info', { cause: safeStringify(error) });
			throw new BadRequestError('Invalid token');
		}

		return {
			claims: { ...claims },
			userInfo: { ...userInfo },
		};
	}

	/**
	 * Logs a token-exchange failure with structured oauth2 fields.
	 * Uses a type guard rather than `as`-cast so TypeScript narrows the shape
	 * safely; reads fields defensively for any non-object thrown value.
	 * `cause` is omitted because oauth4webapi's ResponseBodyError stores the
	 * parsed {error, error_description} JSON as its `.cause`, which would
	 * duplicate the top-level `oauthError`/`oauthErrorDescription` fields.
	 */
	private logTokenExchangeError(error: unknown): void {
		const isOAuthError = (e: unknown): e is Record<string, unknown> =>
			typeof e === 'object' && e !== null;
		const e = isOAuthError(error) ? error : {};
		this.logger.error('Failed to exchange authorization code for tokens', {
			oauthError: typeof e.error === 'string' ? e.error : undefined,
			oauthErrorDescription:
				typeof e.error_description === 'string' ? e.error_description : undefined,
			code: typeof e.code === 'string' ? e.code : undefined,
			message: error instanceof Error ? error.message : safeStringify(error),
		});
	}

	private async applySsoProvisioning(
		person: Person,
		claims: Record<string, unknown>,
		userInfo: Record<string, unknown>,
	) {
		if (await this.provisioningService.isExpressionMappingEnabled()) {
			const context = buildOidcClaimsContext(claims, userInfo);
			await this.provisioningService.provisionExpressionMappedRolesForUser(person, context);
			return;
		}

		const provisioningConfig = await this.provisioningService.getConfig();
		const projectRoleMapping = claims[provisioningConfig.scopesProjectsRolesClaimName];
		const instanceRole = claims[provisioningConfig.scopesInstanceRoleClaimName];
		// Called even when the claim is missing so the configured default condition applies
		await this.provisioningService.provisionInstanceRoleForUser(person, instanceRole);
		if (projectRoleMapping) {
			await this.provisioningService.provisionProjectRolesForUser(person.id, projectRoleMapping);
		}
	}

	/**
	 * Denies the login (before any account is created or session issued) when
	 * role mapping resolves to Block access.
	 */
	private async assertProvisioningLoginAllowed(
		claims: Record<string, unknown>,
		userInfo: Record<string, unknown>,
	) {
		const provisioningConfig = await this.provisioningService.getConfig();
		await this.provisioningService.assertSsoLoginAllowed(
			buildOidcClaimsContext(claims, userInfo),
			claims[provisioningConfig.scopesInstanceRoleClaimName],
		);
	}

	private async broadcastReloadOIDCConfigurationCommand(): Promise<void> {
		if (this.instanceSettings.isMultiMain) {
			const { Publisher } = await import('@n8n/backend-services');
			await Container.get(Publisher).publishCommand({ command: 'reload-oidc-config' });
		}
	}

	private isReloading = false;

	@OnPubSubEvent('reload-oidc-config')
	async reload(): Promise<void> {
		if (this.isReloading) {
			this.logger.warn('OIDC configuration reload already in progress');
			return;
		}
		this.isReloading = true;
		try {
			this.logger.debug('OIDC configuration changed, starting to load it from the database');
			const configFromDB = await this.loadConfigurationFromDatabase(true);
			if (configFromDB) {
				this.oidcConfig = configFromDB;
				this.cachedOidcConfiguration = undefined;
			} else {
				// The settings were cleared or never saved: drop what this main still holds.
				this.oidcConfig = DEFAULT_OIDC_RUNTIME_CONFIG;
				this.cachedOidcConfiguration = undefined;
				this.logger.warn('OIDC configuration not found in database, ignoring reload message');
			}
			await reloadAuthenticationMethod();

			const isOidcLoginEnabled = isOidcCurrentAuthenticationMethod();

			this.logger.debug(`OIDC login is now ${isOidcLoginEnabled ? 'enabled' : 'disabled'}.`);

			Container.get(GlobalConfig).sso.oidc.loginEnabled = isOidcLoginEnabled;
		} catch (error) {
			this.logger.error('OIDC configuration changed, failed to reload OIDC configuration', {
				error,
			});
		} finally {
			this.isReloading = false;
		}
	}

	async loadConfigurationFromDatabase(
		decryptSecret = false,
	): Promise<OidcRuntimeConfig | undefined> {
		const configFromDB = await this.settingsRepository.findByKey(OIDC_PREFERENCES_DB_KEY);

		if (configFromDB) {
			try {
				const configValue = jsonParse<OidcConfigDto>(configFromDB.value);

				if (configValue.discoveryEndpoint === '') return undefined;

				const oidcConfig = OidcConfigDto.parse(configValue);

				const discoveryUrl = new URL(oidcConfig.discoveryEndpoint);

				if (oidcConfig.clientSecret && decryptSecret) {
					oidcConfig.clientSecret = await this.cipher.decryptV2(oidcConfig.clientSecret);
				}
				return {
					...oidcConfig,
					discoveryEndpoint: discoveryUrl,
				};
			} catch (error) {
				this.logger.warn(
					'Failed to load OIDC configuration from database, falling back to default configuration.',

					{ error },
				);
			}
		}
		return undefined;
	}

	async loadConfig(decryptSecret = false): Promise<OidcRuntimeConfig> {
		const currentConfig = await this.loadConfigurationFromDatabase(decryptSecret);

		if (currentConfig) {
			return currentConfig;
		}

		return DEFAULT_OIDC_RUNTIME_CONFIG;
	}

	async updateConfig(newConfig: OidcConfigDto) {
		if (newConfig.loginEnabled) {
			assertAuthenticationMethodCanBeEnabled('oidc');
		}

		let discoveryEndpoint: URL;
		try {
			// Validating that discoveryEndpoint is a valid URL
			discoveryEndpoint = new URL(newConfig.discoveryEndpoint);
		} catch (error) {
			this.logger.error(`The provided endpoint is not a valid URL: ${newConfig.discoveryEndpoint}`);
			throw new UserError('Provided discovery endpoint is not a valid URL');
		}
		if (newConfig.clientSecret === OIDC_CLIENT_SECRET_REDACTED_VALUE) {
			newConfig.clientSecret = this.oidcConfig.clientSecret;
		}
		// Discovery makes network calls, so it runs before the transaction opens.
		const store = this.trustedSourceStoreForSave();
		// An empty client ID means "use the trusted source's client". Only the source can hold one.
		if (!store && (!newConfig.clientId || !newConfig.clientSecret)) {
			throw new UserError('Enter a client ID and a client secret.');
		}
		if (!newConfig.clientId) newConfig.clientSecret = '';
		let issuer = '';
		try {
			const discoveryClient = newConfig.clientId
				? { clientId: newConfig.clientId, clientSecret: newConfig.clientSecret }
				: await this.sourceClientFor(discoveryEndpoint, store);
			const discoveredMetadata = await this.createProxyAwareConfiguration(
				discoveryEndpoint,
				discoveryClient.clientId,
				discoveryClient.clientSecret,
			);
			// TODO: validate Metadata against features
			this.logger.debug(`Discovered OIDC metadata: ${JSON.stringify(discoveredMetadata)}`);
			// The provider names its own issuer; a URL-derived guess can differ from the `iss` claim.
			if (store) issuer = discoveredMetadata.serverMetadata().issuer;
		} catch (error) {
			if (error instanceof UserError) throw error;
			this.logger.error('Failed to discover OIDC metadata', { error });
			throw new UserError('Failed to discover OIDC metadata, based on the provided configuration');
		}

		const currentAuthenticationMethod = getCurrentAuthenticationMethod();
		const authenticationMethod = this.authenticationMethodFor(
			newConfig.loginEnabled,
			currentAuthenticationMethod,
		);

		// One transaction: a failed write leaves the settings, the source and the method as they were.
		const sourceWrite = await this.transactionRunner.run({}, async (ctx) => {
			await this.settingsRepository.upsertByKey(
				OIDC_PREFERENCES_DB_KEY,
				JSON.stringify({
					...newConfig,
					clientSecret: newConfig.clientSecret
						? await this.cipher.encryptV2(newConfig.clientSecret)
						: '',
				}),
				true,
				ctx,
			);
			await saveAuthenticationMethod(authenticationMethod, ctx);
			return await store?.saveSsoLogin(
				{ name: OIDC_TRUSTED_SOURCE_NAME, issuer, config: fromOidcSettings(newConfig) },
				ctx,
			);
		});

		// TODO: Discuss this in product
		// if (this.oidcConfig.loginEnabled && !newConfig.loginEnabled) {
		// 	 await this.deleteAllOidcIdentities();
		// }

		// In-memory state and the shared cache change only after the commit.
		if (store && sourceWrite) {
			await store.invalidateAfterSsoWrite(sourceWrite);
			await this.discoverWrittenSource(sourceWrite);
		}
		this.oidcConfig = {
			...newConfig,
			discoveryEndpoint,
		};
		this.cachedOidcConfiguration = undefined; // reset cached configuration
		this.logger.debug(
			`OIDC login is now ${this.oidcConfig.loginEnabled ? 'enabled' : 'disabled'}.`,
		);

		Container.get(GlobalConfig).sso.oidc.loginEnabled = newConfig.loginEnabled;
		applyAuthenticationMethod(authenticationMethod);
		if (!newConfig.loginEnabled && currentAuthenticationMethod === 'oidc') {
			await emitSsoLoginDisabled('oidc');
		}

		await this.broadcastReloadOIDCConfigurationCommand();
	}

	/**
	 * The registered client of the trusted source for the provider behind `discoveryEndpoint`.
	 * Discovery without a client reads the issuer, which selects the source.
	 */
	private async sourceClientFor(
		discoveryEndpoint: URL,
		store: TrustedSourceDbStore | undefined,
	): Promise<{ clientId: string; clientSecret: string }> {
		const noClient = new UserError(
			'Enter a client ID, or add a client to the trusted source for this issuer.',
		);
		if (!store) throw noClient;
		const metadata = await this.createProxyAwareConfiguration(discoveryEndpoint, 'n8n', '');
		const source = await store.getByIssuer(metadata.serverMetadata().issuer);
		const client =
			source?.config.authentication.type === 'oauth2'
				? source.config.authentication.client
				: undefined;
		if (client?.kind !== 'registered') throw noClient;
		return { clientId: client.clientId, clientSecret: client.clientSecret ?? '' };
	}

	/**
	 * Sets the OIDC settings back to the defaults. Called after the trusted source that held the
	 * OIDC login is deleted, so the settings do not point at a missing source.
	 */
	async clearSettings(): Promise<void> {
		await this.settingsRepository.upsertByKey(
			OIDC_PREFERENCES_DB_KEY,
			JSON.stringify(DEFAULT_OIDC_CONFIG),
			true,
			{},
		);
		this.oidcConfig = DEFAULT_OIDC_RUNTIME_CONFIG;
		this.cachedOidcConfiguration = undefined;
		Container.get(GlobalConfig).sso.oidc.loginEnabled = false;
		await this.broadcastReloadOIDCConfigurationCommand();
	}

	/**
	 * The store, when the save also writes the built-in trusted source. Nothing reads that source
	 * yet, so an instance without the inbound-auth module saves the settings without it.
	 */
	private trustedSourceStoreForSave(): TrustedSourceDbStore | undefined {
		if (!isEnvFeatureEnabled('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE')) return undefined;
		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			this.logger.warn(
				'The OIDC settings are not stored as a trusted source: the inbound-auth-core module is not active',
			);
			return undefined;
		}
		return Container.get(TrustedSourceDbStore);
	}

	/** Discovery never throws for one source: a failed run leaves the status for the next run. */
	private async discoverSource(id: string): Promise<void> {
		try {
			await Container.get(TrustedSourceDiscoveryService).refresh(id);
		} catch (error) {
			this.logger.warn('Could not discover the OIDC trusted source', { id, error });
		}
	}

	/** The save makes the source `healthy` at once, so the login can verify with its keys. */
	private async discoverWrittenSource(write: SsoSourceWrite): Promise<void> {
		// The last row is the source that holds the login now; earlier rows lost it.
		const target = write.rows.at(-1);
		if (target) await this.discoverSource(target.id);
	}

	/**
	 * With the flag on, copies the settings row into the trusted source when no source holds
	 * `login.oidc`. Several mains can run this: the one that loses the insert race gets a
	 * unique-constraint error and leaves the source to the winner.
	 */
	private async copySettingsToTrustedSource(settings: OidcRuntimeConfig): Promise<void> {
		const store = this.sourceStore();
		if (!store) return;
		try {
			if (await this.findOidcSource(store)) return;

			const discovered = await this.createProxyAwareConfiguration(
				settings.discoveryEndpoint,
				settings.clientId,
				settings.clientSecret,
			);
			const issuer = discovered.serverMetadata().issuer;
			const input = {
				name: OIDC_TRUSTED_SOURCE_NAME,
				issuer,
				config: fromOidcSettings({
					...settings,
					discoveryEndpoint: settings.discoveryEndpoint.toString(),
				}),
			};
			let write: SsoSourceWrite;
			try {
				write = await this.transactionRunner.run(
					{},
					async (ctx) => await store.saveSsoLogin(input, ctx),
				);
			} catch (error) {
				if (error instanceof SsoTrustedSourceConflictError || isUniqueConstraintError(error)) {
					this.logger.debug('Another instance copied the OIDC settings into a trusted source');
					return;
				}
				throw error;
			}
			await store.invalidateAfterSsoWrite(write);
			this.logger.info('Copied the OIDC settings into a trusted source', { issuer });
			await this.discoverWrittenSource(write);
		} catch (error) {
			this.logger.warn(
				'Could not copy the OIDC settings into a trusted source; the login keeps working from the settings',
				{ reason: error instanceof Error ? error.message : safeStringify(error) },
			);
		}
	}

	private async verifyIdTokenWithSource(
		source: TrustedSource,
		idToken: string | undefined,
		clientId: string,
	): Promise<void> {
		if (!idToken) throw new AuthError('OIDC login failed: the provider returned no ID token');
		try {
			await this.verifyWithStoredKeys(await this.withKeys(source), idToken, clientId);
			return;
		} catch (error) {
			if (!isKeyFailure(error) || !(await this.refreshKeys(source.id))) {
				throw this.refusal(source, error);
			}
		}
		// The provider may have rotated its keys since the last discovery: one fresh fetch.
		const fresh = (await this.sourceStore()?.getById(source.id)) ?? source;
		try {
			await this.verifyWithStoredKeys(await this.withKeys(fresh), idToken, clientId);
		} catch (error) {
			throw this.refusal(source, error);
		}
	}

	private async verifyWithStoredKeys(source: TrustedSource, idToken: string, clientId: string) {
		await Container.get(Oauth2BearerDriver).verifyAgainstSource(idToken, source, {
			audience: clientId,
		});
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

	/** One fetch for each source each minute: bad callbacks must not become a flood of fetches. */
	private async refreshKeys(id: string): Promise<boolean> {
		const now = Date.now();
		if (now - (this.keysRefreshedAt.get(id) ?? 0) < KEY_REFRESH_MIN_INTERVAL_MS) return false;
		this.keysRefreshedAt.set(id, now);
		await this.discoverSource(id);
		return true;
	}

	/** The keys come from discovery; a source that has none yet is discovered once. */
	private async withKeys(source: TrustedSource): Promise<TrustedSource> {
		const hasKeys = (candidate?: TrustedSource) =>
			candidate?.metadata?.documents.some((document) => document.kind === 'jwks') ?? false;
		if (hasKeys(source)) return source;
		await this.discoverSource(source.id);
		const fresh = await this.sourceStore()?.getById(source.id);
		if (!fresh || !hasKeys(fresh)) {
			throw new AuthError('OIDC login failed: the provider keys are not available yet');
		}
		return fresh;
	}

	/** SSO methods switch only to email; turning OIDC off while another method is active keeps it. */
	private authenticationMethodFor(
		enabled: boolean,
		currentAuthenticationMethod: AuthProviderType,
	): AuthProviderType {
		if (enabled) {
			assertAuthenticationMethodCanBeEnabled('oidc');
			return 'oidc';
		}
		return currentAuthenticationMethod === 'oidc' ? 'email' : currentAuthenticationMethod;
	}

	private async setOidcLoginEnabled(enabled: boolean): Promise<void> {
		const currentAuthenticationMethod = getCurrentAuthenticationMethod();

		Container.get(GlobalConfig).sso.oidc.loginEnabled = enabled;
		await setCurrentAuthenticationMethod(
			this.authenticationMethodFor(enabled, currentAuthenticationMethod),
		);

		if (!enabled && currentAuthenticationMethod === 'oidc') await emitSsoLoginDisabled('oidc');
	}

	private cachedOidcConfiguration:
		| ({
				configuration: Promise<openidClientTypes.Configuration>;
				validTill: Date;
		  } & OidcRuntimeConfig)
		| undefined;

	/**
	 * Creates a configuration for openid-client whose HTTP calls route through the outbound HTTP factory.
	 */
	private async createProxyAwareConfiguration(
		discoveryUrl: URL,
		clientId: string,
		clientSecret: string,
	): Promise<openidClientTypes.Configuration> {
		await this.loadOpenIdClient();

		const customFetch = this.outboundHttp
			.transport({
				// SSRF is explicitly disabled: the discovery endpoint (and the issuer's
				// token/userinfo endpoints reached with the same `customFetch`) is
				// admin-configured and may legitimately point at an internal IdP, so enabling
				// SSRF protection here would block valid internal setups
				useDefaultSsrfPolicy: 'unsafe',
				// `proxy` defaults = `'env'`
			})
			.asCustomFetch() as unknown as openidClientTypes.CustomFetch;

		const configuration = await this.openidClient.discovery(
			discoveryUrl,
			clientId,
			clientSecret,
			undefined,
			{
				[this.openidClient.customFetch]: customFetch,
			},
		);

		// Reuse the same fetch for token-exchange / userinfo on the returned configuration.
		configuration[this.openidClient.customFetch] = customFetch;

		return configuration;
	}

	private async getOidcConfiguration(
		config: OidcRuntimeConfig = this.oidcConfig,
	): Promise<openidClientTypes.Configuration> {
		const now = Date.now();
		if (
			this.cachedOidcConfiguration === undefined ||
			now >= this.cachedOidcConfiguration.validTill.getTime() ||
			config.discoveryEndpoint.toString() !==
				this.cachedOidcConfiguration.discoveryEndpoint.toString() ||
			config.clientId !== this.cachedOidcConfiguration.clientId ||
			config.clientSecret !== this.cachedOidcConfiguration.clientSecret
		) {
			const configPromise = this.createProxyAwareConfiguration(
				config.discoveryEndpoint,
				config.clientId,
				config.clientSecret,
			);

			const cacheEntry = {
				...config,
				configuration: configPromise,
				validTill: new Date(Date.now() + 60 * 60 * 1000), // Cache for 1 hour
			};

			this.cachedOidcConfiguration = cacheEntry;

			configPromise.catch(() => {
				if (this.cachedOidcConfiguration === cacheEntry) {
					this.cachedOidcConfiguration = undefined;
				}
			});
		}

		return await this.cachedOidcConfiguration.configuration;
	}
}
