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
	type OperationContext,
	type Person,
	PersonRepository,
	SettingsRepository,
	TransactionRunner,
	UserRepository,
} from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type { TrustedSource } from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { randomUUID } from 'crypto';
import { Cipher, InstanceSettings } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import type * as openidClientTypes from 'openid-client';
import { inspect } from 'util';

import { BadRequestError, ForbiddenError, UserError } from '@n8n/errors';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { buildOidcClaimsContext } from '@/modules/provisioning.ee/claims-context.builder';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { EventService, JwtService, UrlService } from '@n8n/backend-services';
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
import { UserAvatarService } from '@/user-avatar/user-avatar.service';

import {
	OIDC_CLIENT_SECRET_REDACTED_VALUE,
	OIDC_ID_TOKEN_PURPOSE,
	OIDC_PREFERENCES_DB_KEY,
} from './constants';
import {
	parseOidcLoginPath,
	type OidcLoginFallbackReason,
	type OidcLoginFallbackStage,
	type OidcLoginPath,
} from './oidc-login-path';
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

/**
 * The settings of one login step, and where they come from. `fallbackReason` is set when the
 * step could not use the trusted source.
 */
type OidcLogin = {
	path: OidcLoginPath['path'];
	config: OidcRuntimeConfig;
	fallbackReason?: OidcLoginFallbackReason;
};

const toLoginPath = ({ path, fallbackReason }: OidcLogin): OidcLoginPath =>
	fallbackReason ? { path, fallbackReason } : { path };

/** The authorization URL of a login start, and the signed state and nonce for the cookies. */
type OidcAuthorization = { url: URL; state: string; nonce: string };

/** A callback that signed the user in. */
type OidcSignedIn = { user: Person; idToken?: string; loginPath: OidcLoginPath };

/**
 * A callback on the trusted-source path failed after it used the code, or the provider sent no
 * code. The login starts again with the settings row.
 */
type OidcLoginRestart = { restart: OidcAuthorization };

type OidcCallback = { callbackUrl: URL; storedState: string; storedNonce: string };

type OidcTokens = openidClientTypes.TokenEndpointResponse &
	openidClientTypes.TokenEndpointResponseHelpers;

/** What a callback does when one step fails. `reason` names the step. */
type RecoverStep = (
	reason: OidcLoginFallbackReason,
	error: unknown,
) => Promise<OidcSignedIn | OidcLoginRestart>;

/** The settings-row path has no fallback, so a failed step fails the callback, as before. */
const failAsBefore: RecoverStep = async (_reason, error) => {
	throw error;
};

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
		private readonly eventService: EventService,
		private readonly userAvatarService: UserAvatarService,
	) {}

	async init() {
		this.oidcConfig = await this.loadConfig(true);
		this.logger.debug(`OIDC login is ${this.oidcConfig.loginEnabled ? 'enabled' : 'disabled'}.`);
		await this.setOidcLoginEnabled(this.oidcConfig.loginEnabled);
		if (this.oidcConfig.loginEnabled) {
			await this.loadOpenIdClient();
		}
		// Not awaited: the start does not wait for the provider. With the SSO trusted source flag on,
		// the login uses the settings row until a source holds it.
		void this.trustedSourceSync.syncOnStartup({
			readSettings: async (ctx) => await this.readStoredSettings(ctx),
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
	 * With the SSO trusted source flag on, it also carries the path that the start
	 * chose: the code works only once, so the callback must use the same settings.
	 */
	generateState(testMode = false, redirectUrl?: string, loginPath?: OidcLoginPath) {
		const state = `n8n_state:${randomUUID()}`;
		const payload: Record<string, unknown> = { state };
		if (testMode) {
			payload.testMode = true;
		}
		if (redirectUrl && redirectUrl !== '/') {
			payload.redirectUrl = redirectUrl;
		}
		if (loginPath) {
			payload.loginPath = loginPath.path;
			if (loginPath.fallbackReason) payload.loginFallbackReason = loginPath.fallbackReason;
		}
		return {
			signed: this.jwtService.sign('oidcState', payload, { expiresIn: '15m' }),
			plaintext: state,
		};
	}

	verifyState(signedState: string): {
		state: string;
		testMode?: boolean;
		redirectUrl?: string;
		loginPath?: OidcLoginPath;
	} {
		let state: string;
		let testMode: boolean | undefined;
		let redirectUrl: unknown;
		let loginPath: OidcLoginPath | undefined;
		try {
			const decodedState = this.jwtService.verify('oidcState', signedState);
			state = decodedState?.state;
			testMode = decodedState?.testMode;
			redirectUrl = decodedState?.redirectUrl;
			loginPath = parseOidcLoginPath(decodedState?.loginPath, decodedState?.loginFallbackReason);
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
			...(loginPath && { loginPath }),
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
	 * Throws when the OIDC login is off. `path` is the path of a login that already ran, so the
	 * check uses the settings of that login. On the trusted-source path, the source decides. When
	 * the source cannot be read again, the settings row decides, because the save writes both in
	 * one transaction. The login itself used the source, so this logs a warning and does not report
	 * a fallback. The authentication method must be OIDC too.
	 */
	async assertOidcLoginEnabled(path: OidcLoginPath['path']): Promise<void> {
		if (path === 'trusted-source' && isSsoLoginThroughTrustedSourceEnabled()) {
			const read = await this.readLoginSource();
			if (read.ok) {
				this.assertLoginEnabled(read.settings.loginEnabled);
				return;
			}
			this.logger.warn(
				'The OIDC login could not read the trusted source again to check that the login is on, so the saved OIDC settings decide',
				{ reason: read.reason, detail: read.detail },
			);
		}
		this.assertLoginEnabled(this.oidcConfig.loginEnabled);
	}

	private isLoginEnabled(loginEnabled: boolean): boolean {
		return loginEnabled && isOidcCurrentAuthenticationMethod();
	}

	private assertLoginEnabled(loginEnabled: boolean): void {
		if (!this.isLoginEnabled(loginEnabled)) {
			throw new ForbiddenError('OIDC login is not enabled');
		}
	}

	async generateLoginUrl(redirectUrl?: string): Promise<OidcAuthorization> {
		const login = await this.loginFor('login-start');
		this.assertLoginEnabled(login.config.loginEnabled);
		await this.loadOpenIdClient();
		if (login.path === 'settings-row')
			return await this.authorize(login, 'login-start', redirectUrl);

		// On the trusted-source path, a failed step starts the login with the settings row.
		let configuration: openidClientTypes.Configuration;
		try {
			configuration = await this.configurationFor(login, 'login-start');
		} catch (error) {
			return await this.authorizeOnSettingsRow(
				'login-start',
				'discovery-failed',
				error,
				redirectUrl,
			);
		}
		try {
			return await this.authorizeWith(configuration, login, 'login-start', redirectUrl);
		} catch (error) {
			return await this.authorizeOnSettingsRow(
				'login-start',
				'unexpected-error',
				error,
				redirectUrl,
			);
		}
	}

	/** The authorization URL of a login start with the settings of `login`. */
	private async authorize(
		login: OidcLogin,
		stage: OidcLoginFallbackStage,
		redirectUrl?: string,
	): Promise<OidcAuthorization> {
		const configuration = await this.configurationFor(login, stage);
		return await this.authorizeWith(configuration, login, stage, redirectUrl);
	}

	private async authorizeWith(
		configuration: openidClientTypes.Configuration,
		login: OidcLogin,
		stage: OidcLoginFallbackStage,
		redirectUrl?: string,
	): Promise<OidcAuthorization> {
		const state = this.generateState(stage === 'test', redirectUrl, this.statePathOf(login));
		const nonce = this.generateNonce();
		const url = await this.buildAuthorizationUrl(configuration, login.config, state, nonce);
		return { url, state: state.signed, nonce: nonce.signed };
	}

	/**
	 * Reports the failed step and starts the login with the settings row. The state records the
	 * settings row, so the callback of this start does not fall back again.
	 */
	private async authorizeOnSettingsRow(
		stage: OidcLoginFallbackStage,
		reason: OidcLoginFallbackReason,
		error: unknown,
		redirectUrl?: string,
	): Promise<OidcAuthorization> {
		const row = await this.fallBackOrThrow(stage, reason, error);
		return await this.authorize(row, stage, redirectUrl);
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
	 * RP-Initiated Logout (`id_token_hint`), and the path of the login, so the
	 * controller can check again with the same settings that the login is on.
	 *
	 * On the trusted-source path, a failed step reports the fallback and uses the settings row. The
	 * code works only once: while it is unused, the callback uses it with the settings row. After
	 * that, the result is a restart: a new login start with the settings row.
	 */
	async loginUser(
		callbackUrl: URL,
		storedState: string,
		storedNonce: string,
	): Promise<OidcSignedIn | OidcLoginRestart> {
		const login = await this.callbackLogin(storedState, 'callback');
		this.assertLoginEnabled(login.config.loginEnabled);
		await this.loadOpenIdClient();
		const callbackRequest: OidcCallback = { callbackUrl, storedState, storedNonce };

		// The user said no at the provider, so a new start only asks again.
		const providerError = callbackUrl.searchParams.get('error');
		if (login.path === 'settings-row' || providerError === 'access_denied') {
			return await this.completeCallback(login, callbackRequest, failAsBefore);
		}

		// openid-client also refuses another state, but the recovery below would start a new login.
		// Another state is not a failure of the trusted source, so the callback fails at once.
		this.assertCallbackState(callbackUrl, storedState);

		return await this.completeCallback(login, callbackRequest, async (reason, error) => {
			const row = await this.fallBackOrThrow('callback', reason, error);
			if (reason === 'discovery-failed' && providerError === null) {
				// n8n did not send the code yet, so the settings row can still use it.
				return await this.completeCallback(row, callbackRequest, failAsBefore);
			}
			const { redirectUrl } = this.verifyState(storedState);
			return { restart: await this.authorize(row, 'callback', redirectUrl) };
		});
	}

	/** Throws when the callback does not carry the state that the start signed. */
	private assertCallbackState(callbackUrl: URL, storedState: string): void {
		const { state } = this.verifyState(storedState);
		if (callbackUrl.searchParams.get('state') !== state) {
			this.logger.error('The state of the OIDC callback is not the state of the login start');
			throw new BadRequestError('Invalid state');
		}
	}

	/**
	 * Exchanges the code with the settings of `login` and resolves the user. A failed step until
	 * the user lookup calls `recover` with its reason. An invalid signed state or nonce, and a
	 * failure while n8n finds, creates or refuses the user, fail at once: they are not failures of
	 * the trusted source.
	 */
	private async completeCallback(
		login: OidcLogin,
		{ callbackUrl, storedState, storedNonce }: OidcCallback,
		recover: RecoverStep,
	): Promise<OidcSignedIn | OidcLoginRestart> {
		let configuration: openidClientTypes.Configuration;
		try {
			configuration = await this.configurationFor(login, 'callback');
		} catch (error) {
			return await recover('discovery-failed', error);
		}

		const { state: expectedState } = this.verifyState(storedState);
		const expectedNonce = this.verifyNonce(storedNonce);

		let tokens: OidcTokens;
		try {
			tokens = await this.exchangeCode(configuration, callbackUrl, expectedState, expectedNonce);
		} catch (error) {
			const reason = callbackUrl.searchParams.has('error') ? 'idp-error' : 'code-exchange-failed';
			return await recover(reason, error);
		}

		let claims: openidClientTypes.IDToken;
		try {
			claims = this.readClaims(tokens);
		} catch (error) {
			return await recover('token-invalid', error);
		}

		let userInfo: openidClientTypes.UserInfoResponse | openidClientTypes.IDToken;
		try {
			userInfo = await this.readUserInfo(configuration, tokens, claims);
		} catch (error) {
			return await recover('userinfo-failed', error);
		}

		const user = await this.resolveUser(login.config, claims, userInfo);
		const { hostname } = login.config.discoveryEndpoint;
		// The profile picture is optional. Its download must not delay sign-in.
		void this.userAvatarService.syncSsoPicture(user, userInfo.picture, {
			allowHostname: hostname,
			provider: hostname,
		});
		return { user, idToken: tokens.id_token, loginPath: toLoginPath(login) };
	}

	/** Exchanges the code once. openid-client checks the state, the nonce and the ID token. */
	private async exchangeCode(
		configuration: openidClientTypes.Configuration,
		callbackUrl: URL,
		expectedState: string,
		expectedNonce: string,
	): Promise<OidcTokens> {
		try {
			return await this.openidClient.authorizationCodeGrant(configuration, callbackUrl, {
				expectedState,
				expectedNonce,
			});
		} catch (error) {
			this.logTokenExchangeError(error);
			throw new BadRequestError('Invalid authorization code');
		}
	}

	private readClaims(tokens: OidcTokens): openidClientTypes.IDToken {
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
		return claims;
	}

	/** The UserInfo response, or the ID token claims when the provider has no UserInfo endpoint. */
	private async readUserInfo(
		configuration: openidClientTypes.Configuration,
		tokens: OidcTokens,
		claims: openidClientTypes.IDToken,
	): Promise<openidClientTypes.UserInfoResponse | openidClientTypes.IDToken> {
		try {
			return configuration.serverMetadata().userinfo_endpoint
				? await this.openidClient.fetchUserInfo(configuration, tokens.access_token, claims.sub)
				: claims;
		} catch (error) {
			this.logger.error('Failed to fetch user info', { cause: safeStringify(error) });
			throw new BadRequestError('Invalid token');
		}
	}

	/** Finds, links or creates the n8n user of the claims. Throws when n8n refuses the user. */
	private async resolveUser(
		config: OidcRuntimeConfig,
		claims: openidClientTypes.IDToken,
		userInfo: openidClientTypes.UserInfoResponse | openidClientTypes.IDToken,
	): Promise<Person> {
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

			return openidUser.user;
		}

		const foundPerson = await this.personRepository.findByEmailWithAuthIdentities(email);

		if (foundPerson) {
			// Linking to an existing account uses the email as the key, so only do it
			// when the IdP says the email is verified.
			this.assertEmailVerified(userInfo.email_verified, config);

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

			return foundPerson;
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

		return user;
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
		const login = await this.loginFor('logout');
		// RP-Initiated Logout is opt-in: when disabled, sign-out stays local to n8n.
		if (!login.config.rpInitiatedLogoutEnabled) {
			return undefined;
		}

		await this.loadOpenIdClient();
		let configuration: openidClientTypes.Configuration;
		try {
			configuration = await this.configurationFor(login, 'logout');
		} catch (error) {
			if (login.path === 'settings-row') throw error;
			// On the trusted-source path, a failed discovery uses the settings row.
			const row = await this.fallBackOrThrow('logout', 'discovery-failed', error);
			if (!row.config.rpInitiatedLogoutEnabled) return undefined;
			configuration = await this.configurationFor(row, 'logout');
		}
		return this.buildEndSessionUrl(configuration, idToken);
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
	async generateTestLoginUrl(): Promise<OidcAuthorization> {
		await this.loadOpenIdClient();
		const login = await this.loginFor('test');
		return await this.authorize(login, 'test');
	}

	/**
	 * With the SSO trusted source flag on, `loginPath` tells the admin where the settings of the
	 * test came from, and why.
	 */
	async processTestCallback(
		callbackUrl: URL,
		storedState: string,
		storedNonce: string,
	): Promise<{
		claims: Record<string, unknown>;
		userInfo: Record<string, unknown>;
		loginPath?: OidcLoginPath;
	}> {
		await this.loadOpenIdClient();
		const login = await this.callbackLogin(storedState, 'test');
		const configuration = await this.configurationFor(login, 'test');

		const { state: expectedState } = this.verifyState(storedState);
		const expectedNonce = this.verifyNonce(storedNonce);

		const tokens = await this.exchangeCode(
			configuration,
			callbackUrl,
			expectedState,
			expectedNonce,
		);
		const claims = this.readClaims(tokens);
		const userInfo = await this.readUserInfo(configuration, tokens, claims);

		return {
			claims: { ...claims },
			userInfo: { ...userInfo },
			...(isSsoLoginThroughTrustedSourceEnabled() && { loginPath: toLoginPath(login) }),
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
		// Called even when the claim is missing: a missing claim means no project roles
		await this.provisioningService.provisionProjectRolesForUser(person.id, projectRoleMapping);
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
	private async readStoredSettings(ctx?: OperationContext): Promise<StoredOidcSettings> {
		const row = ctx
			? await this.settingsRepository.findByKeyInContext(OIDC_PREFERENCES_DB_KEY, ctx)
			: await this.settingsRepository.findByKey(OIDC_PREFERENCES_DB_KEY);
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
	 * before. With the flag on, the source that holds the OIDC login. When the step cannot read
	 * that source, it uses the settings row and reports the fallback.
	 */
	private async loginFor(stage: OidcLoginFallbackStage): Promise<OidcLogin> {
		if (!isSsoLoginThroughTrustedSourceEnabled()) return await this.rowLogin(stage);

		const read = await this.readLoginSource();
		if (!read.ok) return await this.rowFallback(stage, read.reason, read.detail);
		const { settings } = read;
		return {
			path: 'trusted-source',
			config: { ...settings, discoveryEndpoint: new URL(settings.discoveryEndpoint) },
		};
	}

	/**
	 * The settings of a callback. The code works only once, so the callback uses the path that the
	 * start chose. The settings row serves a state without a path, as before.
	 */
	private async callbackLogin(storedState: string, stage: 'callback' | 'test'): Promise<OidcLogin> {
		if (!isSsoLoginThroughTrustedSourceEnabled()) return await this.rowLogin(stage);

		const { loginPath } = this.verifyState(storedState);
		if (loginPath?.path === 'trusted-source') return await this.loginFor(stage);
		// The start reported the fallback. Keep its reason for the result of a connection test.
		const login = await this.rowLogin(stage);
		login.fallbackReason = loginPath?.fallbackReason;
		return login;
	}

	/** The settings row. The login reads it from memory. Test mode reads the saved row, as before. */
	private async rowLogin(stage: OidcLoginFallbackStage): Promise<OidcLogin> {
		return {
			path: 'settings-row',
			config: stage === 'test' ? await this.loadConfig(true) : this.oidcConfig,
		};
	}

	/**
	 * The settings row, after the step could not read the source. A row that turns the login off
	 * refuses the login, so no user signs in through the fallback, and the step reports nothing.
	 * A connection test runs also when the login is off, so it always reports.
	 */
	private async rowFallback(
		stage: OidcLoginFallbackStage,
		reason: OidcLoginFallbackReason,
		detail: string,
	): Promise<OidcLogin> {
		const login = await this.rowLogin(stage);
		login.fallbackReason = reason;
		if (stage === 'test' || this.isLoginEnabled(login.config.loginEnabled)) {
			this.reportFallback(stage, reason, detail);
		}
		return login;
	}

	/**
	 * The settings row, after a step on the trusted-source path failed with `error`. When the row
	 * turns the login off, there is nothing to fall back to, so it throws `error`.
	 */
	private async fallBackOrThrow(
		stage: OidcLoginFallbackStage,
		reason: OidcLoginFallbackReason,
		error: unknown,
	): Promise<OidcLogin> {
		const row = await this.rowFallback(stage, reason, ensureError(error).message);
		if (!this.isLoginEnabled(row.config.loginEnabled)) throw error;
		return row;
	}

	/** Logs one fallback and sends the event. The event has only bounded values. */
	private reportFallback(
		stage: OidcLoginFallbackStage,
		reason: OidcLoginFallbackReason,
		detail?: string,
	): void {
		this.logger.error(
			'The OIDC login could not use the trusted source, so it falls back to the saved OIDC settings',
			{
				stage,
				reason,
				detail,
			},
		);
		this.eventService.emit('oidc-login-fallback-used', { reason, stage });
	}

	/** The path for the signed state. With the flag off, the state has no path, as before. */
	private statePathOf(login: OidcLogin): OidcLoginPath | undefined {
		return isSsoLoginThroughTrustedSourceEnabled() ? toLoginPath(login) : undefined;
	}

	/**
	 * The trusted source that holds the OIDC login, with its settings, or why the login cannot use
	 * it. Read from the database on each call, as the SAML login does, so a save on another
	 * instance applies at once. The login takes only the settings from the source and runs
	 * discovery as before, so the status and the stored documents of the source do not count.
	 */
	private async readLoginSource(): Promise<
		| { ok: true; settings: OidcConfigDto }
		| { ok: false; reason: 'source-unreadable' | 'no-holder'; detail: string }
	> {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			return {
				ok: false,
				reason: 'source-unreadable',
				detail: 'the inbound-auth-core module is not active',
			};
		}
		let source: TrustedSource | undefined;
		try {
			source = await Container.get(TrustedSourceDbStore).findSsoLoginSource('oidc');
		} catch (error) {
			return { ok: false, reason: 'source-unreadable', detail: ensureError(error).message };
		}
		const settings = source ? toOidcSettings(source.config) : undefined;
		if (!source || !settings) {
			return {
				ok: false,
				reason: 'no-holder',
				detail: 'no single trusted source holds the OIDC login',
			};
		}
		return { ok: true, settings };
	}

	/**
	 * The openid-client configuration for `login`, from live discovery as before. With the SSO
	 * trusted source flag on, the discovery endpoint, client ID and secret come from the source.
	 */
	private async configurationFor(
		login: OidcLogin,
		stage: OidcLoginFallbackStage,
	): Promise<openidClientTypes.Configuration> {
		// Test mode reads the settings for each test, so it also runs discovery each time, as before.
		if (stage === 'test') {
			return await this.createProxyAwareConfiguration(
				login.config.discoveryEndpoint,
				login.config.clientId,
				login.config.clientSecret,
			);
		}
		return await this.getOidcConfiguration(login.config);
	}

	/**
	 * The configuration from discovery for `config`, kept for one hour. A change of the discovery
	 * endpoint, client ID or secret runs discovery again.
	 */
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
