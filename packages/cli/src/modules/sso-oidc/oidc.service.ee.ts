import { OidcConfigDto } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { GlobalConfig } from '@n8n/config';
import {
	AuthIdentity,
	AuthIdentityRepository,
	type AuthProviderType,
	isPerson,
	isValidEmail,
	GLOBAL_MEMBER_ROLE,
	type Person,
	PersonRepository,
	SettingsRepository,
	TransactionRunner,
	UserRepository,
} from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type { AuthorizationServerMetadata, TrustedSource } from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { randomUUID } from 'crypto';
import { Cipher, InstanceSettings } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import type * as openidClientTypes from 'openid-client';
import { inspect } from 'util';

import { BadRequestError, ForbiddenError, UserError } from '@n8n/errors';
import { OidcIdTokenVerifier } from '@/modules/inbound-auth-core/oidc-id-token.verifier';
import { TrustedSourceDiscoveryService } from '@/modules/inbound-auth-core/trusted-source-discovery.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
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
import { isSsoLoginThroughTrustedSourceEnabled } from '@/sso.ee/sso-trusted-source-flag';

import {
	OIDC_CLIENT_SECRET_REDACTED_VALUE,
	OIDC_ID_TOKEN_PURPOSE,
	OIDC_PREFERENCES_DB_KEY,
} from './constants';
import { parseStoredOidcSettings, type StoredOidcSettings } from './oidc-settings';
import { toOidcSettings } from './oidc-trusted-source';
import { OidcTrustedSourceSyncService } from './oidc-trusted-source-sync.service';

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

/** The settings of one login step. `source` is set when the trusted source decides the login. */
type OidcLogin = { config: OidcRuntimeConfig; source?: TrustedSource };

/** A login, or a connection test. A test tells the admin why it cannot run. */
type OidcLoginMode = 'login' | 'test';

/**
 * The stored document is JSON that passed the metadata schema, so openid-client can read it. The
 * login needs the two endpoints of the code flow.
 */
const isUsableServerMetadata = (
	document: AuthorizationServerMetadata,
): document is AuthorizationServerMetadata & openidClientTypes.ServerMetadata =>
	typeof document.authorization_endpoint === 'string' &&
	typeof document.token_endpoint === 'string';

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
		private readonly trustedSourceSync: OidcTrustedSourceSyncService,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	async init() {
		this.oidcConfig = await this.loadConfig(true);
		this.logger.debug(`OIDC login is ${this.oidcConfig.loginEnabled ? 'enabled' : 'disabled'}.`);
		await this.setOidcLoginEnabled(this.oidcConfig.loginEnabled);
		if (this.oidcConfig.loginEnabled) {
			await this.loadOpenIdClient();
		}
		// Not awaited: the start does not wait for the provider. With the SSO trusted source flag on,
		// the login refuses until a source holds it.
		void this.trustedSourceSync.syncOnStartup({
			readSettings: async () => await this.readStoredSettings(),
			discoverIssuer: async (settings) => await this.discoverIssuer(settings),
		});
	}

	private async discoverIssuer(settings: OidcConfigDto): Promise<string> {
		const configuration = await this.createProxyAwareConfiguration(
			new URL(settings.discoveryEndpoint),
			settings.clientId,
			settings.clientSecret,
		);
		return configuration.serverMetadata().issuer;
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
			clientSecret: OIDC_CLIENT_SECRET_REDACTED_VALUE,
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

	/**
	 * Throws when the OIDC login is off. With the SSO trusted source flag on, the source that holds
	 * the login decides, and the authentication method must be OIDC too.
	 */
	async assertOidcLoginEnabled(): Promise<void> {
		this.assertLoginEnabled(await this.loginFor('login'));
	}

	private assertLoginEnabled({ config }: OidcLogin): void {
		if (!config.loginEnabled || !isOidcCurrentAuthenticationMethod()) {
			throw new ForbiddenError('OIDC login is not enabled');
		}
	}

	async generateLoginUrl(
		redirectUrl?: string,
	): Promise<{ url: URL; state: string; nonce: string }> {
		const login = await this.loginFor('login');
		this.assertLoginEnabled(login);
		await this.loadOpenIdClient();
		const configuration = await this.configurationFor(login, 'login');

		const state = this.generateState(false, redirectUrl);
		const nonce = this.generateNonce();

		const url = await this.buildAuthorizationUrl(configuration, login.config, state, nonce);
		return { url, state: state.signed, nonce: nonce.signed };
	}

	private async buildAuthorizationUrl(
		configuration: openidClientTypes.Configuration,
		config: OidcRuntimeConfig,
		state: { plaintext: string },
		nonce: { plaintext: string },
	): Promise<URL> {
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

		return this.openidClient.buildAuthorizationUrl(configuration, {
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
		const login = await this.loginFor('login');
		this.assertLoginEnabled(login);
		await this.loadOpenIdClient();
		const configuration = await this.configurationFor(login, 'login');

		const { state: expectedState } = this.verifyState(storedState);
		const expectedNonce = this.verifyNonce(storedNonce);

		const { tokens, claims, userInfo } = await this.exchangeCode(
			login,
			configuration,
			callbackUrl,
			{ expectedState, expectedNonce },
			'login',
		);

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
			this.assertEmailVerified(userInfo.email_verified, login.config);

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
		return await this.cipher.encryptV2({ purpose: OIDC_ID_TOKEN_PURPOSE, idToken });
	}

	/**
	 * Decrypts a previously stored OIDC ID token. Returns `undefined` when
	 * the value cannot be decrypted (e.g. tampered cookie or rotated
	 * encryption key) or was not created by {@link encryptIdToken}, in which
	 * case sign-out degrades to a local logout.
	 */
	async decryptIdToken(encryptedIdToken: string): Promise<string | undefined> {
		try {
			const stored = jsonParse<unknown>(await this.cipher.decryptV2(encryptedIdToken), {
				fallbackValue: null,
			});
			if (
				isRecord(stored) &&
				stored.purpose === OIDC_ID_TOKEN_PURPOSE &&
				typeof stored.idToken === 'string' &&
				stored.idToken !== ''
			) {
				return stored.idToken;
			}
			this.logger.warn('The stored OIDC ID token has an unexpected format');
			return undefined;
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
		if (isSsoLoginThroughTrustedSourceEnabled()) return await this.sourceEndSessionUrl(idToken);

		// RP-Initiated Logout is opt-in: when disabled, sign-out stays local to n8n.
		if (!this.oidcConfig.rpInitiatedLogoutEnabled) {
			return undefined;
		}

		await this.loadOpenIdClient();
		const configuration = await this.getOidcConfiguration();
		return this.buildEndSessionUrl(configuration, idToken);
	}

	/**
	 * The logout URL from the settings and the discovery document of the source. The n8n session
	 * is already gone, so when the source cannot be used, sign-out stays local to n8n.
	 */
	private async sourceEndSessionUrl(idToken: string): Promise<URL | undefined> {
		const read = await this.readLoginSource();
		if (read.ok && !read.settings.rpInitiatedLogoutEnabled) return undefined;

		await this.loadOpenIdClient();
		const stored = read.ok ? await this.storedConfiguration(read.source, read.settings) : read;
		if (!stored.ok) {
			this.logger.warn(`OIDC RP-initiated logout skipped: ${stored.cause}`);
			return undefined;
		}
		return this.buildEndSessionUrl(stored.configuration, idToken);
	}

	private buildEndSessionUrl(
		configuration: openidClientTypes.Configuration,
		idToken: string,
	): URL | undefined {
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
	private assertEmailVerified(emailVerified: unknown, config: OidcRuntimeConfig): void {
		const isVerified = emailVerified === true || emailVerified === 'true';
		const isExplicitlyUnverified = emailVerified === false || emailVerified === 'false';

		if (isExplicitlyUnverified || (config.emailVerifiedRequired && !isVerified)) {
			throw new BadRequestError('Email address is not verified by the identity provider');
		}
	}

	/** Test mode runs also when the login is off, so it does not check that the login is on. */
	async generateTestLoginUrl(): Promise<{ url: URL; state: string; nonce: string }> {
		await this.loadOpenIdClient();
		const login = await this.loginFor('test');
		const configuration = await this.configurationFor(login, 'test');

		const state = this.generateState(true);
		const nonce = this.generateNonce();

		const url = await this.buildAuthorizationUrl(configuration, login.config, state, nonce);
		return { url, state: state.signed, nonce: nonce.signed };
	}

	async processTestCallback(
		callbackUrl: URL,
		storedState: string,
		storedNonce: string,
	): Promise<{ claims: Record<string, unknown>; userInfo: Record<string, unknown> }> {
		await this.loadOpenIdClient();
		const login = await this.loginFor('test');
		const configuration = await this.configurationFor(login, 'test');

		const { state: expectedState } = this.verifyState(storedState);
		const expectedNonce = this.verifyNonce(storedNonce);

		const { claims, userInfo } = await this.exchangeCode(
			login,
			configuration,
			callbackUrl,
			{ expectedState, expectedNonce },
			'test',
		);

		return {
			claims: { ...claims },
			userInfo: { ...userInfo },
		};
	}

	/**
	 * Exchanges the code one time, with openid-client and the settings of `login`. With a source,
	 * the source also checks the ID token.
	 */
	private async exchangeCode(
		login: OidcLogin,
		configuration: openidClientTypes.Configuration,
		callbackUrl: URL,
		checks: { expectedState: string; expectedNonce: string },
		mode: OidcLoginMode,
	) {
		let tokens;
		try {
			tokens = await this.openidClient.authorizationCodeGrant(configuration, callbackUrl, checks);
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

		if (login.source) {
			await this.checkIdTokenWithSource(
				login.source,
				login.config,
				tokens.id_token,
				checks.expectedNonce,
				mode,
			);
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

		return { tokens, claims, userInfo };
	}

	/**
	 * openid-client checks the claims of the ID token, but not its signature. The source checks
	 * both, with the keys that discovery stored on it.
	 */
	private async checkIdTokenWithSource(
		source: TrustedSource,
		{ clientId, clientSecret }: OidcRuntimeConfig,
		idToken: string | undefined,
		nonce: string,
		mode: OidcLoginMode,
	): Promise<void> {
		const invalidToken = new BadRequestError('Invalid token');
		if (idToken === undefined) {
			throw this.refuse(mode, 'the token response has no ID token', invalidToken);
		}
		const result = await Container.get(OidcIdTokenVerifier).verify({
			source,
			idToken,
			clientId,
			clientSecret,
			nonce,
		});
		if (!result.ok) {
			const detail = result.detail ? `: ${result.detail}` : '';
			throw this.refuse(
				mode,
				`the ID token failed the check of the trusted source (${result.reason}${detail})`,
				invalidToken,
			);
		}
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
				this.logger.warn('OIDC configuration not found in database, ignoring reload message');
			}
			await reloadAuthenticationMethod();

			const isOidcLoginEnabled = isOidcCurrentAuthenticationMethod();

			this.logger.debug(`OIDC login is now ${isOidcLoginEnabled ? 'enabled' : 'disabled'}.`);

			this.globalConfig.sso.oidc.loginEnabled = isOidcLoginEnabled;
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

	/** The stored settings for the trusted-source sync, or why they cannot be used. */
	private async readStoredSettings(): Promise<StoredOidcSettings> {
		const row = await this.settingsRepository.findByKey(OIDC_PREFERENCES_DB_KEY);
		return await parseStoredOidcSettings(
			row?.value,
			async (secret) => await this.cipher.decryptV2(secret),
		);
	}

	async loadConfig(decryptSecret = false): Promise<OidcRuntimeConfig> {
		const currentConfig = await this.loadConfigurationFromDatabase(decryptSecret);

		if (currentConfig) {
			return currentConfig;
		}

		return DEFAULT_OIDC_RUNTIME_CONFIG;
	}

	/**
	 * The saved settings, for the admin to read. With the SSO trusted source flag on, they come from
	 * the source that holds the OIDC login. Without such a source, they come from the settings row,
	 * as with the flag off. The client secret can be in plain text: redact it.
	 */
	async loadSavedConfig(): Promise<OidcRuntimeConfig> {
		if (isSsoLoginThroughTrustedSourceEnabled()) {
			const settings = await this.trustedSourceSync.readFromSource();
			if (settings) return { ...settings, discoveryEndpoint: new URL(settings.discoveryEndpoint) };
		}
		return await this.loadConfig();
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
		// Before the network call: a save without the module cannot write the source.
		const store = this.trustedSourceSync.storeForSave();
		if (newConfig.clientSecret === OIDC_CLIENT_SECRET_REDACTED_VALUE) {
			newConfig.clientSecret = this.oidcConfig.clientSecret;
		}
		// Discovery makes network calls, so it runs before the transaction opens.
		let issuer: string;
		try {
			const discoveredMetadata = await this.createProxyAwareConfiguration(
				discoveryEndpoint,
				newConfig.clientId,
				newConfig.clientSecret,
			);
			// TODO: validate Metadata against features
			this.logger.debug(`Discovered OIDC metadata: ${JSON.stringify(discoveredMetadata)}`);
			// The provider names its own issuer; a URL-derived guess can differ from the `iss` claim.
			issuer = discoveredMetadata.serverMetadata().issuer;
		} catch (error) {
			this.logger.error('Failed to discover OIDC metadata', { error });
			throw new UserError('Failed to discover OIDC metadata, based on the provided configuration');
		}

		const currentAuthenticationMethod = getCurrentAuthenticationMethod();
		const authenticationMethod = this.authenticationMethodFor(
			newConfig.loginEnabled,
			currentAuthenticationMethod,
		);

		// One transaction: a failed write leaves the settings, the method and the source as they were.
		const source = await this.transactionRunner.run({}, async (ctx) => {
			// First, because it takes the trusted source write lock. Every trusted source write takes
			// that lock first, so the lock order is the same and no deadlock occurs. The lock also
			// makes two saves run one after the other.
			const written = await this.trustedSourceSync.storeInTransaction(
				store,
				issuer,
				newConfig,
				ctx,
			);
			await this.settingsRepository.upsertByKey(
				OIDC_PREFERENCES_DB_KEY,
				JSON.stringify({
					...newConfig,
					clientSecret: await this.cipher.encryptV2(newConfig.clientSecret),
				}),
				true,
				ctx,
			);
			await saveAuthenticationMethod(authenticationMethod, ctx);
			return written;
		});

		// TODO: Discuss this in product
		// if (this.oidcConfig.loginEnabled && !newConfig.loginEnabled) {
		// 	 await this.deleteAllOidcIdentities();
		// }

		// Before the in-memory state changes: a login that sees the new settings must not read the
		// old source from the cache. A cache failure is logged and does not fail the saved change.
		await source.invalidateCache();
		// After the commit, so a save that rolls back reports no change.
		this.trustedSourceSync.reportSaved(source);

		// In-memory state changes only after the commit.
		this.oidcConfig = {
			...newConfig,
			discoveryEndpoint,
		};
		this.cachedOidcConfiguration = undefined; // reset cached configuration
		this.logger.debug(
			`OIDC login is now ${this.oidcConfig.loginEnabled ? 'enabled' : 'disabled'}.`,
		);

		this.globalConfig.sso.oidc.loginEnabled = newConfig.loginEnabled;
		applyAuthenticationMethod(authenticationMethod);
		if (!newConfig.loginEnabled && currentAuthenticationMethod === 'oidc') {
			await emitSsoLoginDisabled('oidc');
		}

		await this.broadcastReloadOIDCConfigurationCommand();

		// Last, so that the network call does not delay the switch. The login reads the discovery
		// document of the source, and the background task can add it up to one hour later. Awaited,
		// so that a connection test right after the save finds the document.
		await this.refreshDiscovery(source.id);
	}

	/** Discovery of the source now. A failure is logged and does not fail the saved change. */
	private async refreshDiscovery(sourceId: string): Promise<void> {
		try {
			await Container.get(TrustedSourceDiscoveryService).refresh(sourceId);
		} catch (error) {
			this.logger.warn('Could not refresh the discovery documents of the OIDC trusted source', {
				id: sourceId,
				reason: ensureError(error).message,
			});
		}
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

		this.globalConfig.sso.oidc.loginEnabled = enabled;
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

		const customFetch = this.ssoCustomFetch();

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

	/** The fetch for discovery, token and userinfo calls of the login. */
	private ssoCustomFetch(): openidClientTypes.CustomFetch {
		return this.outboundHttp
			.transport({
				// SSRF is explicitly disabled: the discovery endpoint (and the issuer's
				// token/userinfo endpoints reached with the same `customFetch`) is
				// admin-configured and may legitimately point at an internal IdP, so enabling
				// SSRF protection here would block valid internal setups
				useDefaultSsrfPolicy: 'unsafe',
				// `proxy` defaults = `'env'`
			})
			.asCustomFetch() as unknown as openidClientTypes.CustomFetch;
	}

	/**
	 * The settings of a login step. With the SSO trusted source flag off, the settings row, as
	 * before. With the flag on, only the source that holds the OIDC login.
	 * @throws when the flag is on and the step cannot use the source
	 */
	private async loginFor(mode: OidcLoginMode): Promise<OidcLogin> {
		if (!isSsoLoginThroughTrustedSourceEnabled()) {
			// Test mode reads the saved row, as before.
			return { config: mode === 'test' ? await this.loadConfig(true) : this.oidcConfig };
		}
		const read = await this.readLoginSource();
		if (!read.ok) throw this.refuse(mode, read.cause);
		const { source, settings } = read;
		return {
			source,
			config: { ...settings, discoveryEndpoint: new URL(settings.discoveryEndpoint) },
		};
	}

	/**
	 * The trusted source that holds the OIDC login, with its settings. Read from the database on
	 * each call, as the SAML login does, so a save on another instance applies at once. As for
	 * SAML, the status does not count: a failed discovery run keeps the documents of the last good
	 * run, and the login uses them. `cause` is in plain words, because test mode shows it to the
	 * admin.
	 */
	private async readLoginSource(): Promise<
		{ ok: true; source: TrustedSource; settings: OidcConfigDto } | { ok: false; cause: string }
	> {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			return { ok: false, cause: 'the inbound-auth-core module is not active' };
		}
		const source = await Container.get(TrustedSourceDbStore).findSsoLoginSource('oidc');
		const settings = source ? toOidcSettings(source.config) : undefined;
		if (!source || !settings) {
			return { ok: false, cause: 'no single trusted source holds the OIDC login' };
		}
		return { ok: true, source, settings };
	}

	/**
	 * Logs why the step cannot go on. A login shows the user no detail. Test mode shows the cause,
	 * so the admin can correct the source.
	 */
	private refuse(
		mode: OidcLoginMode,
		cause: string,
		loginError: Error = new ForbiddenError('OIDC login is not enabled'),
	): Error {
		this.logger.warn(`OIDC ${mode} refused: ${cause}`);
		return mode === 'test'
			? new UserError(`Cannot test the OIDC login of the trusted source: ${cause}`)
			: loginError;
	}

	/**
	 * The openid-client configuration for `login`. The settings row uses live discovery, as
	 * before. The source uses the discovery document stored on it, with no network call.
	 */
	private async configurationFor(
		login: OidcLogin,
		mode: OidcLoginMode,
	): Promise<openidClientTypes.Configuration> {
		if (login.source) {
			const stored = await this.storedConfiguration(login.source, login.config);
			if (!stored.ok) throw this.refuse(mode, stored.cause);
			return stored.configuration;
		}
		// Test mode reads the settings for each test, so it also runs discovery each time, as before.
		if (mode === 'test') {
			return await this.createProxyAwareConfiguration(
				login.config.discoveryEndpoint,
				login.config.clientId,
				login.config.clientSecret,
			);
		}
		return await this.getOidcConfiguration();
	}

	/**
	 * The configuration from the `openid-configuration` document that discovery stored on the source.
	 * openid-client discovery reads it from a fetch that gives the stored document, with no network
	 * call. Thus openid-client applies the same provider rules as live discovery, for example for
	 * Microsoft Entra ID.
	 */
	private async storedConfiguration(
		source: TrustedSource,
		{
			clientId,
			clientSecret,
			discoveryEndpoint,
		}: { clientId: string; clientSecret: string; discoveryEndpoint: string | URL },
	): Promise<
		{ ok: true; configuration: openidClientTypes.Configuration } | { ok: false; cause: string }
	> {
		const stored = source.metadata?.documents.find(
			(document) => document.kind === 'openid-configuration',
		);
		if (stored?.kind !== 'openid-configuration') {
			return { ok: false, cause: 'the trusted source has no OIDC discovery document' };
		}
		const { document } = stored;
		if (document.issuer !== source.issuer) {
			return {
				ok: false,
				cause: 'the OIDC discovery document of the trusted source names another issuer',
			};
		}
		if (!isUsableServerMetadata(document)) {
			return {
				ok: false,
				cause:
					'the OIDC discovery document of the trusted source has no authorization or token endpoint',
			};
		}

		try {
			// Discovery makes one request: the request for the discovery document.
			const storedDocument: openidClientTypes.CustomFetch = async () =>
				new Response(JSON.stringify(document), {
					headers: { 'content-type': 'application/json' },
				});
			const configuration = await this.openidClient.discovery(
				new URL(discoveryEndpoint),
				clientId,
				clientSecret,
				undefined,
				{ [this.openidClient.customFetch]: storedDocument },
			);
			// The same fetch as live discovery, for the token and userinfo calls.
			configuration[this.openidClient.customFetch] = this.ssoCustomFetch();
			return { ok: true, configuration };
		} catch (error) {
			return {
				ok: false,
				cause: `the OIDC discovery document of the trusted source is not usable (${ensureError(error).message})`,
			};
		}
	}

	private async getOidcConfiguration(): Promise<openidClientTypes.Configuration> {
		const now = Date.now();
		if (
			this.cachedOidcConfiguration === undefined ||
			now >= this.cachedOidcConfiguration.validTill.getTime() ||
			this.oidcConfig.discoveryEndpoint.toString() !==
				this.cachedOidcConfiguration.discoveryEndpoint.toString() ||
			this.oidcConfig.clientId !== this.cachedOidcConfiguration.clientId ||
			this.oidcConfig.clientSecret !== this.cachedOidcConfiguration.clientSecret
		) {
			const configPromise = this.createProxyAwareConfiguration(
				this.oidcConfig.discoveryEndpoint,
				this.oidcConfig.clientId,
				this.oidcConfig.clientSecret,
			);

			const cacheEntry = {
				...this.oidcConfig,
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
