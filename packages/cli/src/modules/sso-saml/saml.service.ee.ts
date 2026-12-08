import type { SamlPreferences, SamlPreferencesAttributeMapping } from '@n8n/api-types';
import { isEnvFeatureEnabled, Logger, ModuleRegistry } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { GlobalConfig } from '@n8n/config';
import type { Person } from '@n8n/db';
import {
	AuthIdentityRepository,
	isPerson,
	isUniqueConstraintError,
	isValidEmail,
	PersonRepository,
	SettingsRepository,
	TransactionRunner,
} from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { truncate } from '@n8n/utils/string/truncate';
import { createPublicKey, randomBytes, X509Certificate } from 'crypto';
import type express from 'express';
import { Cipher, InstanceSettings } from 'n8n-core';
import { CREDENTIAL_BLANKING_VALUE, jsonParse } from 'n8n-workflow';
import { type IdentityProviderInstance, type ServiceProviderInstance } from 'samlify';
import type {
	BindingContext,
	ESamlHttpRequest,
	PostBindingContext,
} from 'samlify/types/src/entity';

import { AuthError, BadRequestError, ForbiddenError, UnexpectedError } from '@n8n/errors';
import type { TrustedSource } from '@n8n/inbound-auth';
import { InvalidSamlMetadataError } from '@/modules/inbound-auth-core/saml/invalid-saml-metadata.error';
import {
	SamlLoginDriver,
	SamlResponseRejectedError,
	type SamlProvider,
} from '@/modules/inbound-auth-core/saml/saml-login.driver';
import { SamlValidator } from '@/modules/inbound-auth-core/saml/saml-validator';
import {
	SsoTrustedSourceConflictError,
	TrustedSourceDbStore,
	type SaveSsoLoginInput,
	type SsoSourceWrite,
} from '@/modules/inbound-auth-core/trusted-source.store';
import { buildSamlClaimsContext } from '@/modules/provisioning.ee/claims-context.builder';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { CacheService, EventService, UrlService } from '@n8n/backend-services';
import {
	getSamlLoginLabel,
	isSamlLicensedAndEnabled,
	isSamlLoginEnabled,
	isSsoJustInTimeProvisioningEnabled,
	reloadAuthenticationMethod,
} from '@/sso.ee/sso-helpers';

import { SAML_PREFERENCES_DB_KEY } from './constants';
import { InvalidSamlMetadataUrlError } from './errors/invalid-saml-metadata-url.error';
import { SamlEmailNotVerifiedError } from './errors/saml-email-not-verified.error';
import { SamlLoginDisabledError } from './errors/saml-login-disabled.error';
import {
	createUserFromSamlAttributes,
	getMappedSamlAttributesFromFlowResult,
	setSamlLoginEnabled,
	setSamlLoginLabel,
	updateUserFromSamlAttributes,
} from './saml-helpers';
import { fromSamlSettings, SAML_TRUSTED_SOURCE_NAME, toSamlSettings } from './saml-trusted-source';
import {
	getServiceProviderEntityId,
	getServiceProviderInstance,
	getServiceProviderReturnUrl,
} from './service-provider.ee';
import type { SamlLoginBinding, SamlUserAttributes } from './types';

const TEST_CONFIG_TTL_MS = 10 * 60 * 1000;
const TEST_CONFIG_CACHE_PREFIX = 'saml:pending-test-config:';

@Service()
export class SamlService {
	private identityProviderInstance: IdentityProviderInstance | undefined;

	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	private samlify: typeof import('samlify') | undefined;

	private _samlPreferences: SamlPreferences = {
		mapping: {
			email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
			firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
			lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
			userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
		},
		metadata: '',
		metadataUrl: '',
		ignoreSSL: false,
		loginBinding: 'redirect',
		acsBinding: 'post',
		authnRequestsSigned: false,
		signingPrivateKey: undefined,
		signingCertificate: undefined,
		loginEnabled: false,
		loginLabel: 'SAML',
		wantAssertionsSigned: true,
		wantMessageSigned: true,
		relayState: this.urlService.getInstanceBaseUrl(),
		signatureConfig: {
			prefix: 'ds',
			location: {
				reference: '/samlp:Response/saml:Issuer',
				action: 'after',
			},
		},
	};

	get samlPreferences(): SamlPreferences {
		return {
			...this._samlPreferences,
			loginEnabled: isSamlLoginEnabled(),
			loginLabel: getSamlLoginLabel(),
		};
	}

	constructor(
		private readonly logger: Logger,
		private readonly urlService: UrlService,
		private readonly validator: SamlValidator,
		private readonly personRepository: PersonRepository,
		private readonly settingsRepository: SettingsRepository,
		private readonly instanceSettings: InstanceSettings,
		private readonly provisioningService: ProvisioningService,
		private readonly cipher: Cipher,
		private readonly cacheService: CacheService,
		private readonly outboundHttp: OutboundHttp,
		private readonly authIdentityRepository: AuthIdentityRepository,
		private readonly eventService: EventService,
		private readonly samlDriver: SamlLoginDriver,
		private readonly transactionRunner: TransactionRunner,
		private readonly moduleRegistry: ModuleRegistry,
	) {}

	/**
	 * Checks if SAML request signing is enabled via feature flag.
	 * @returns true if N8N_ENV_FEAT_SIGNED_SAML_REQUESTS is set to 'true', false otherwise
	 */
	isSignedSamlRequestsEnabled(): boolean {
		return process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS === 'true';
	}

	/**
	 * Returns the decrypted signing private key for internal use (e.g., signing SAML requests).
	 * @throws BadRequestError if decryption fails
	 */
	private async getDecryptedSigningPrivateKey(): Promise<string | undefined> {
		if (!this.isSignedSamlRequestsEnabled()) return undefined;
		if (!this._samlPreferences.signingPrivateKey) return undefined;
		try {
			return await this.cipher.decryptV2(this._samlPreferences.signingPrivateKey);
		} catch {
			throw new BadRequestError(
				'Failed to decrypt SAML signing private key. The key may be corrupted.',
			);
		}
	}

	private isValidPemPrivateKey(pem: string): boolean {
		return /^-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+-----END (?:RSA |EC )?PRIVATE KEY-----/.test(
			pem.trim(),
		);
	}

	private isValidPemCertificate(pem: string): boolean {
		return /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(pem.trim());
	}

	private validateKeyPairMatch(privateKeyPem: string, certificatePem: string): boolean {
		try {
			const pubKeyFromPrivate = createPublicKey(privateKeyPem);
			const cert = new X509Certificate(certificatePem);
			const pubKeyFromCert = cert.publicKey;

			return pubKeyFromPrivate
				.export({ type: 'spki', format: 'der' })
				.equals(pubKeyFromCert.export({ type: 'spki', format: 'der' }));
		} catch {
			return false;
		}
	}

	private async validateSigningKeyConfiguration(prefs: Partial<SamlPreferences>): Promise<void> {
		// Treat the blanking value as "keep existing" — the UI sends it back for redacted fields
		// Treat empty string as "clear this field"
		const isClearingKey = prefs.signingPrivateKey === '';
		const isClearingCert = prefs.signingCertificate === '';
		const isNewKey =
			!!prefs.signingPrivateKey && prefs.signingPrivateKey !== CREDENTIAL_BLANKING_VALUE;
		const isNewCert = !!prefs.signingCertificate;
		const hasNewSigningFields = isNewKey || isNewCert;

		if (hasNewSigningFields && !this.isSignedSamlRequestsEnabled()) {
			throw new BadRequestError(
				'SAML request signing is not enabled. Set N8N_ENV_FEAT_SIGNED_SAML_REQUESTS=true to enable this feature.',
			);
		}

		if (!this.isSignedSamlRequestsEnabled()) return;

		if (isNewKey && !this.isValidPemPrivateKey(prefs.signingPrivateKey!)) {
			throw new BadRequestError(
				'Invalid signing private key format. Must be a PEM-encoded private key.',
			);
		}

		if (isNewCert && !this.isValidPemCertificate(prefs.signingCertificate!)) {
			throw new BadRequestError(
				'Invalid signing certificate format. Must be a PEM-encoded certificate.',
			);
		}

		const willHaveAuthnRequestsSigned =
			prefs.authnRequestsSigned ?? this._samlPreferences.authnRequestsSigned;

		if (willHaveAuthnRequestsSigned) {
			// Determine the effective key/cert after this update would be applied
			const effectiveKey = isClearingKey
				? undefined
				: isNewKey
					? prefs.signingPrivateKey!
					: await this.getDecryptedSigningPrivateKey();
			const effectiveCert = isClearingCert
				? undefined
				: isNewCert
					? prefs.signingCertificate!
					: this._samlPreferences.signingCertificate;

			if (!effectiveKey || !effectiveCert) {
				throw new BadRequestError(
					'Both signingPrivateKey and signingCertificate are required when authnRequestsSigned is enabled.',
				);
			}

			if (!this.validateKeyPairMatch(effectiveKey, effectiveCert)) {
				throw new BadRequestError(
					'The signing private key and certificate do not match. Please provide a matching key/certificate pair.',
				);
			}
		}
	}

	async init(): Promise<void> {
		try {
			// load preferences first but do not apply so as to not load samlify unnecessarily
			await this.loadFromDbAndApplySamlPreferences(false);
			if (isSamlLicensedAndEnabled()) {
				await this.validator.init();
				await this.loadSamlify();
				await this.loadFromDbAndApplySamlPreferences(true);
			}
		} catch (error) {
			// If the SAML configuration has been corrupted in the database we'll
			// delete the corrupted configuration and enable email logins again.
			if (
				error instanceof InvalidSamlMetadataUrlError ||
				error instanceof InvalidSamlMetadataError ||
				error instanceof SyntaxError
			) {
				this.logger.warn(
					`SAML initialization failed because of invalid metadata in database: ${error.message}. IMPORTANT: Disabling SAML and switching to email-based login for all users. Please review your configuration and re-enable SAML.`,
				);
				await this.reset();
			} else {
				throw error;
			}
		}
		await this.copySettingsToTrustedSource();
	}

	async loadSamlify() {
		if (this.samlify === undefined) {
			this.logger.debug('Loading samlify library into memory');
			await this.validator.init();
			this.samlify = await import('samlify');
		}

		// The trusted-source layer checks the login responses: it sets the schema validator.
		await this.samlDriver.init();
	}

	getIdentityProviderInstance(forceRecreate = false): IdentityProviderInstance {
		if (this.samlify === undefined) {
			throw new UnexpectedError('Samlify is not initialized');
		}
		if (!this._samlPreferences.metadata) {
			throw new InvalidSamlMetadataError(
				'No IdP metadata configured. Please provide valid identity provider metadata.',
			);
		}
		if (this.identityProviderInstance === undefined || forceRecreate) {
			this.identityProviderInstance = this.samlify.IdentityProvider({
				metadata: this._samlPreferences.metadata,
			});
		}

		this.validator.validateIdentityProvider(this.identityProviderInstance);

		return this.identityProviderInstance;
	}

	getServiceProviderInstance(): ServiceProviderInstance {
		if (this.samlify === undefined) {
			throw new UnexpectedError('Samlify is not initialized');
		}
		return getServiceProviderInstance(this._samlPreferences, this.samlify);
	}

	/**
	 * Generate a login request URL.
	 * When `metadata` is provided, creates a temporary IdP from it (for testing without saving).
	 * Otherwise uses the cached IdP from persisted preferences.
	 */
	async getLoginRequestUrl(
		relayState?: string,
		binding?: SamlLoginBinding,
		metadata?: string,
		connectionTest = false,
	): Promise<{
		binding: SamlLoginBinding;
		context: BindingContext | PostBindingContext;
	}> {
		await this.loadSamlify();
		if (this.samlify === undefined) {
			throw new UnexpectedError('Samlify is not initialized');
		}

		let idp: IdentityProviderInstance;
		let prefs: SamlPreferences = this._samlPreferences;
		if (metadata) {
			idp = await this.createIdentityProviderFromMetadata(metadata);
		} else if (connectionTest) {
			idp = this.getIdentityProviderInstance();
		} else {
			const resolved = await this.resolveLoginSettings();
			prefs = resolved.prefs;
			idp = resolved.source
				? this.samlDriver.identityProviderOfSource(resolved.source)
				: this.getIdentityProviderInstance();
		}

		binding ??= prefs.loginBinding ?? 'redirect';
		const sp = this.getServiceProviderInstance();
		const loginRequest = sp.createLoginRequest(idp, binding, {
			relayState: relayState ?? this.urlService.getInstanceBaseUrl(),
		});
		return {
			binding,
			context: binding === 'post' ? loginRequest : loginRequest,
		};
	}

	/**
	 * Temporarily stores IdP metadata for a pending connection test so it can be
	 * retrieved when the IdP posts back to the ACS endpoint. Uses the shared
	 * cache service so it works across instances in a multi-main setup. Returns
	 * an opaque token to be embedded in the RelayState.
	 */
	async storePendingTestConfig(metadata: string): Promise<string> {
		const testId = randomBytes(6).toString('hex');
		await this.cacheService.set(
			`${TEST_CONFIG_CACHE_PREFIX}${testId}`,
			metadata,
			TEST_CONFIG_TTL_MS,
		);
		return testId;
	}

	/**
	 * Retrieves and removes the pending test metadata associated with the given
	 * token. Returns undefined if the token is unknown or expired.
	 */
	async consumePendingTestConfig(testId: string): Promise<string | undefined> {
		const key = `${TEST_CONFIG_CACHE_PREFIX}${testId}`;
		const metadata = await this.cacheService.get<string>(key);
		if (metadata === undefined) return undefined;
		await this.cacheService.delete(key);
		return metadata;
	}

	private async createIdentityProviderFromMetadata(
		metadata: string,
	): Promise<IdentityProviderInstance> {
		await this.loadSamlify();
		if (this.samlify === undefined) {
			throw new UnexpectedError('Samlify is not initialized');
		}
		const validationResult = await this.validator.validateMetadata(metadata);
		if (!validationResult) {
			throw new InvalidSamlMetadataError();
		}
		const idp = this.samlify.IdentityProvider({ metadata });
		this.validator.validateIdentityProvider(idp);
		return idp;
	}

	async handleSamlLogin(
		req: express.Request,
		binding: SamlLoginBinding,
		metadataOverride?: string,
		connectionTest = false,
	): Promise<{
		authenticatedUser: Person | undefined;
		attributes: SamlUserAttributes;
		rawAttributes: Record<string, unknown>;
		onboardingRequired: boolean;
	}> {
		const {
			mapped: attributes,
			raw: rawAttributes,
			prefs,
		} = await this.getAttributesFromLoginResponse(req, binding, metadataOverride, connectionTest);

		// Deny a blocked login before any account is created or session issued
		await this.provisioningService.assertSsoLoginAllowed(
			buildSamlClaimsContext(rawAttributes),
			attributes.n8nInstanceRole,
		);

		if (attributes.email) {
			const lowerCasedEmail = attributes.email.toLowerCase();

			if (!isValidEmail(lowerCasedEmail)) {
				throw new BadRequestError('Invalid email format');
			}

			// The SAML identity is the key of an account, so resolve it before the email
			const identity = await this.authIdentityRepository.findByProviderIdWithUser(
				attributes.userPrincipalName,
				'saml',
			);
			if (identity?.user) {
				if (!isPerson(identity.user)) {
					throw new ForbiddenError('A service account cannot log in with SAML');
				}
				if (identity.user.email?.toLowerCase() !== lowerCasedEmail) {
					// The identity is authoritative. A different asserted email usually means the
					// identity provider sends one principal name for more than one person.
					this.logger.warn(
						'SAML login: asserted email differs from the user linked to this identity',
						{
							userId: identity.user.id,
							providerId: attributes.userPrincipalName,
						},
					);
					this.eventService.emit('user-login-email-conflict', {
						user: identity.user,
						authenticationMethod: 'saml',
						assertedEmail: lowerCasedEmail,
					});
				}
				await this.applySsoProvisioning(identity.user, attributes, rawAttributes);
				return {
					authenticatedUser: identity.user,
					attributes,
					rawAttributes,
					onboardingRequired: false,
				};
			}

			const person = await this.personRepository.findByEmailWithAuthIdentities(lowerCasedEmail);
			if (person) {
				// No identity matches this principal, so the link to the existing user
				// rests on the email alone. The identity provider must vouch for it.
				this.assertEmailVerified(attributes.emailVerified, lowerCasedEmail, prefs);
				this.logger.info(
					'SAML login: linking the asserted principal to an existing user by email',
					{
						userId: person.id,
						providerId: attributes.userPrincipalName,
					},
				);
				const updatedPerson = await updateUserFromSamlAttributes(person, attributes);
				const onboardingRequired = !updatedPerson.firstName || !updatedPerson.lastName;
				await this.applySsoProvisioning(updatedPerson, attributes, rawAttributes);
				return {
					authenticatedUser: updatedPerson,
					attributes,
					rawAttributes,
					onboardingRequired,
				};
			}

			// New users to be created JIT based on SAML attributes
			if (isSsoJustInTimeProvisioningEnabled()) {
				const newUser = await createUserFromSamlAttributes(attributes);
				await this.applySsoProvisioning(newUser, attributes, rawAttributes);
				return {
					authenticatedUser: newUser,
					attributes,
					rawAttributes,
					onboardingRequired: !newUser.firstName || !newUser.lastName,
				};
			}
		}

		return {
			authenticatedUser: undefined,
			attributes,
			rawAttributes,
			onboardingRequired: false,
		};
	}

	/**
	 * Throws when the identity provider did not verify the email that links this login
	 * to an existing user. By default only an explicit `false` is rejected;
	 * `emailVerifiedRequired` also rejects an absent or unknown value.
	 */
	private assertEmailVerified(
		emailVerified: string | undefined,
		email: string,
		prefs: SamlPreferences = this._samlPreferences,
	): void {
		const value =
			typeof emailVerified === 'string' ? emailVerified.trim().toLowerCase() : undefined;
		const isVerified = value === 'true';
		const isExplicitlyUnverified = value === 'false';

		if (isExplicitlyUnverified || (prefs.emailVerifiedRequired && !isVerified)) {
			throw new SamlEmailNotVerifiedError(email);
		}
	}

	private async applySsoProvisioning(
		person: Person,
		attributes: SamlPreferencesAttributeMapping,
		rawAttributes: Record<string, unknown>,
	): Promise<void> {
		if (await this.provisioningService.isExpressionMappingEnabled()) {
			const context = buildSamlClaimsContext(rawAttributes);
			await this.provisioningService.provisionExpressionMappedRolesForUser(person, context);
			return;
		}
		// Called even when the attribute is missing so the configured default condition applies
		await this.provisioningService.provisionInstanceRoleForUser(
			person,
			attributes?.n8nInstanceRole,
		);
		if (attributes?.n8nProjectRoles) {
			await this.provisioningService.provisionProjectRolesForUser(
				person.id,
				attributes.n8nProjectRoles,
			);
		}
	}

	private async broadcastReloadSAMLConfigurationCommand(): Promise<void> {
		if (this.instanceSettings.isMultiMain) {
			const { Publisher } = await import('@n8n/backend-services');
			await Container.get(Publisher).publishCommand({ command: 'reload-saml-config' });
		}
	}

	private isReloading = false;

	@OnPubSubEvent('reload-saml-config')
	async reload(): Promise<void> {
		if (this.isReloading) {
			this.logger.warn('SAML configuration reload already in progress');
			return;
		}
		this.isReloading = true;
		try {
			this.logger.debug('SAML configuration changed, starting to load it from the database');
			// Read the method that the other main saved before the preferences
			// apply. Otherwise this main still has `saml` when SAML login turned
			// off, and it emits `sso-login-disabled` a second time.
			await reloadAuthenticationMethod();

			await this.loadFromDbAndApplySamlPreferences(true, false);

			const samlLoginEnabled = isSamlLoginEnabled();

			this.logger.debug(`SAML login is now ${samlLoginEnabled ? 'enabled' : 'disabled'}.`);

			Container.get(GlobalConfig).sso.saml.loginEnabled = samlLoginEnabled;
		} catch (error) {
			this.logger.error('SAML configuration changed, failed to reload SAML configuration', {
				error,
			});
		} finally {
			this.isReloading = false;
		}
	}

	async setSamlPreferences(
		prefs: Partial<SamlPreferences>,
		tryFallback: boolean = false,
		broadcastReload: boolean = true,
	): Promise<SamlPreferences | undefined> {
		await this.loadSamlify();
		await this.validateSigningKeyConfiguration(prefs);
		const previousMetadataUrl = this._samlPreferences.metadataUrl;
		await this.loadPreferencesWithoutValidation(prefs);
		await this.applyLoadedPreferences(prefs, previousMetadataUrl, tryFallback);
		const result = await this.saveSamlPreferencesToDb();

		if (broadcastReload) {
			await this.broadcastReloadSAMLConfigurationCommand();
		}
		return result;
	}

	private async applyLoadedPreferences(
		prefs: Partial<SamlPreferences>,
		previousMetadataUrl: string | undefined,
		tryFallback: boolean = true,
	): Promise<void> {
		if (prefs.metadataUrl) {
			try {
				const fetchedMetadata = await this.fetchMetadataFromUrl();
				if (fetchedMetadata) {
					this._samlPreferences.metadata = fetchedMetadata;
				} else {
					// in this case the metadata url didn't produce a valid metadata for SAML
					// therefore we are rejecting the change to it
					throw new InvalidSamlMetadataUrlError(prefs.metadataUrl);
				}
			} catch (error) {
				this._samlPreferences.metadataUrl = previousMetadataUrl;
				if (!tryFallback) {
					throw error;
				}
				// we were not able to produce correct metadata from the URL, but
				// in this case we don't care and try to fallback on the saved metadata in the
				// database.
				this.logger.error(
					'SAML initialization detected an invalid metadata URL in database. Trying to initialize from metadata in database if available.',

					{ error },
				);
			}
		} else if (prefs.metadata) {
			const validationResult = await this.validator.validateMetadata(prefs.metadata);
			if (!validationResult) {
				throw new InvalidSamlMetadataError();
			}
		}
		// If SAML login is enabled, we need to ensure that we have valid metadata available
		// if the metadata url is provided and it was possible to fetch and validate that metadata
		// it is now stored in this._samlPreferences.metadata.
		// if no metadata url was provided but metadata directly as XML, it is also already stored
		// in this._samlPreferences.metadata.
		if (isSamlLoginEnabled()) {
			if (this._samlPreferences.metadata) {
				const validationResult = await this.validator.validateMetadata(
					this._samlPreferences.metadata,
				);
				if (!validationResult) {
					throw new InvalidSamlMetadataError();
				}
			} else {
				// in this case SAML login is enabled but no valid metadata is available
				throw new InvalidSamlMetadataError();
			}
		}
		if (this._samlPreferences.metadata) {
			this.getIdentityProviderInstance(true);
		} else {
			// Metadata was cleared — drop the cached IdP so a later configure can recreate it.
			this.identityProviderInstance = undefined;
		}
	}

	async loadPreferencesWithoutValidation(prefs: Partial<SamlPreferences>) {
		await this.applySamlPreferenceFields(prefs);
		this.applyIdpMetadataPreferences(prefs);
		await setSamlLoginEnabled(prefs.loginEnabled ?? isSamlLoginEnabled());
		setSamlLoginLabel(prefs.loginLabel ?? getSamlLoginLabel());
	}

	private async applySamlPreferenceFields(prefs: Partial<SamlPreferences>) {
		this._samlPreferences.loginBinding = prefs.loginBinding ?? this._samlPreferences.loginBinding;
		if (prefs.mapping) {
			// The settings form does not know `emailVerified` yet, so keep the stored
			// value when the mapping arrives without it. An empty string clears it.
			this._samlPreferences.mapping = {
				...prefs.mapping,
				emailVerified: prefs.mapping.emailVerified ?? this._samlPreferences.mapping?.emailVerified,
			};
		}
		this._samlPreferences.ignoreSSL = prefs.ignoreSSL ?? this._samlPreferences.ignoreSSL;
		this._samlPreferences.acsBinding = prefs.acsBinding ?? this._samlPreferences.acsBinding;
		this._samlPreferences.signatureConfig =
			prefs.signatureConfig ?? this._samlPreferences.signatureConfig;
		this._samlPreferences.authnRequestsSigned =
			prefs.authnRequestsSigned ?? this._samlPreferences.authnRequestsSigned;
		this._samlPreferences.wantAssertionsSigned =
			prefs.wantAssertionsSigned ?? this._samlPreferences.wantAssertionsSigned;
		this._samlPreferences.wantMessageSigned =
			prefs.wantMessageSigned ?? this._samlPreferences.wantMessageSigned;
		this._samlPreferences.emailVerifiedRequired =
			prefs.emailVerifiedRequired ?? this._samlPreferences.emailVerifiedRequired;

		if (prefs.signingCertificate === '') {
			this._samlPreferences.signingCertificate = undefined;
		} else {
			this._samlPreferences.signingCertificate =
				prefs.signingCertificate ?? this._samlPreferences.signingCertificate;
		}

		if (
			prefs.signingPrivateKey !== undefined &&
			prefs.signingPrivateKey !== CREDENTIAL_BLANKING_VALUE
		) {
			if (prefs.signingPrivateKey === '') {
				// Empty string clears the stored key
				this._samlPreferences.signingPrivateKey = undefined;
			} else if (this.isValidPemPrivateKey(prefs.signingPrivateKey)) {
				// Plaintext PEM from API → encrypt
				this._samlPreferences.signingPrivateKey = await this.cipher.encryptV2(
					prefs.signingPrivateKey,
				);
			} else {
				// Already-encrypted from DB → store as-is
				this._samlPreferences.signingPrivateKey = prefs.signingPrivateKey;
			}
		}
	}

	/**
	 * Apply IdP metadata sources. `undefined` leaves the field unchanged; `''` clears it
	 * (PUT replacement). Providing XML without a URL also clears the URL alternate.
	 */
	private applyIdpMetadataPreferences(prefs: Partial<SamlPreferences>) {
		if (prefs.metadata !== undefined) {
			this._samlPreferences.metadata = prefs.metadata;
		}
		if (prefs.metadataUrl !== undefined) {
			this._samlPreferences.metadataUrl = prefs.metadataUrl || undefined;
		}
		if (prefs.metadata && !prefs.metadataUrl) {
			this._samlPreferences.metadataUrl = undefined;
		}
	}

	async loadFromDbAndApplySamlPreferences(
		apply = true,
		broadcastReload: boolean = true,
	): Promise<SamlPreferences | undefined> {
		const samlPreferences = await this.settingsRepository.findOne({
			where: { key: SAML_PREFERENCES_DB_KEY },
		});
		if (samlPreferences) {
			const prefs = jsonParse<SamlPreferences>(samlPreferences.value);

			if (prefs) {
				if (apply) {
					// DB data was already validated when originally saved via setSamlPreferences().
					// We must NOT re-validate here because signing keys are stored encrypted
					// and would fail PEM validation. Instead, load preferences directly and
					// apply the SAML configuration (metadata, identity provider, etc.).
					await this.loadSamlify();
					const previousMetadataUrl = this._samlPreferences.metadataUrl;
					await this.loadPreferencesWithoutValidation(prefs);
					await this.applyLoadedPreferences(prefs, previousMetadataUrl);

					if (broadcastReload) {
						await this.broadcastReloadSAMLConfigurationCommand();
					}
				} else {
					await this.loadPreferencesWithoutValidation(prefs);
				}
				return prefs;
			}
		}
		return;
	}

	/**
	 * Writes the settings row. With the flag on, the same transaction also writes the trusted
	 * source that holds `login.saml`; the row stays as the rollback copy.
	 */
	async saveSamlPreferencesToDb(): Promise<SamlPreferences | undefined> {
		const prefs = this.samlPreferences;
		const settingsValue = JSON.stringify(prefs);
		const store = this.trustedSourceStore(true);
		const sourceInput = store ? await this.trustedSourceInputFor(prefs) : undefined;
		const sourceWrite = await this.transactionRunner.run({}, async (ctx) => {
			await this.settingsRepository.upsertByKey(SAML_PREFERENCES_DB_KEY, settingsValue, true, ctx);
			if (!store) return undefined;
			// No metadata means no issuer: no source can hold the SAML login.
			if (!sourceInput) return { rows: await store.removeSsoLoginExcept('saml', undefined, ctx) };
			return await store.saveSsoLogin(sourceInput, ctx);
		});
		if (store && sourceWrite) await store.invalidateAfterSsoWrite(sourceWrite);
		return jsonParse<SamlPreferences>(settingsValue);
	}

	/** The source input for `prefs`, or `undefined` when the metadata names no entity ID. */
	private async trustedSourceInputFor(
		prefs: SamlPreferences,
	): Promise<SaveSsoLoginInput | undefined> {
		const issuer = prefs.metadata ? this.samlDriver.entityIdOf(prefs.metadata) : undefined;
		if (!issuer) return undefined;
		return {
			name: SAML_TRUSTED_SOURCE_NAME,
			issuer,
			config: fromSamlSettings(prefs, await this.plainSigningPrivateKey(prefs.signingPrivateKey)),
		};
	}

	/** The settings row holds the key encrypted; the source is encrypted as a whole. */
	private async plainSigningPrivateKey(stored: string | undefined): Promise<string | undefined> {
		if (!stored) return undefined;
		if (this.isValidPemPrivateKey(stored)) return stored;
		try {
			return await this.cipher.decryptV2(stored);
		} catch (error) {
			this.logger.warn('Could not decrypt the SAML signing key; the trusted source gets none', {
				error,
			});
			return undefined;
		}
	}

	/**
	 * The store, when the trusted source is the authority for the SAML login. An instance without
	 * the inbound-auth module keeps the settings row as the authority.
	 */
	private trustedSourceStore(warn = false): TrustedSourceDbStore | undefined {
		if (!isEnvFeatureEnabled('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE')) return undefined;
		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			if (warn) {
				this.logger.warn(
					'The SAML settings are not stored as a trusted source: the inbound-auth-core module is not active',
				);
			}
			return undefined;
		}
		return Container.get(TrustedSourceDbStore);
	}

	private async findSamlSource(store: TrustedSourceDbStore): Promise<TrustedSource | undefined> {
		return (await store.listAll()).find((source) => source.config.login?.saml !== undefined);
	}

	/**
	 * The settings the login runs on: the trusted source's when the flag is on, else the settings
	 * row's. With the flag on, no source or a disabled login refuses the login.
	 */
	private async resolveLoginSettings(): Promise<{
		prefs: SamlPreferences;
		source?: TrustedSource;
	}> {
		const store = this.trustedSourceStore();
		if (!store) return { prefs: this._samlPreferences };
		const source = await this.findSamlSource(store);
		const prefs = source ? toSamlSettings(source.config) : undefined;
		if (!source || !prefs?.loginEnabled) throw new SamlLoginDisabledError();
		return { prefs, source };
	}

	/**
	 * With the flag on, copies the settings row into a trusted source when no source holds
	 * `login.saml`. Several mains can run this: the one that loses the insert race gets a conflict
	 * and leaves the source to the winner. A failure never stops the boot.
	 */
	async copySettingsToTrustedSource(): Promise<void> {
		const store = this.trustedSourceStore();
		if (!store) return;
		try {
			const row = await this.settingsRepository.findByKey(SAML_PREFERENCES_DB_KEY);
			if (!row) return;
			if ((await store.findSsoLoginHolders('saml', {})).length > 0) return;
			const prefs = jsonParse<SamlPreferences>(row.value);
			const input = await this.trustedSourceInputFor(prefs);
			if (!input) {
				this.logger.debug('The SAML settings name no IdP entity ID; nothing to copy');
				return;
			}
			let write: SsoSourceWrite;
			try {
				write = await this.transactionRunner.run(
					{},
					async (ctx) => await store.saveSsoLogin(input, ctx),
				);
			} catch (error) {
				if (error instanceof SsoTrustedSourceConflictError || isUniqueConstraintError(error)) {
					this.logger.debug('Another instance copied the SAML settings into a trusted source', {
						reason: error.message,
					});
					return;
				}
				throw error;
			}
			await store.invalidateAfterSsoWrite(write);
			this.logger.info('Copied the SAML settings into a trusted source', { issuer: input.issuer });
		} catch (error) {
			this.logger.warn(
				'Could not copy the SAML settings into a trusted source; n8n starts without it, and the SAML login is refused until the settings are saved again',
				{ reason: error instanceof Error ? error.message : String(error) },
			);
		}
	}

	async fetchMetadataFromUrl(
		metadataUrl?: string,
		ignoreSSL?: boolean,
	): Promise<string | undefined> {
		await this.loadSamlify();
		const url = metadataUrl ?? this._samlPreferences.metadataUrl;
		const shouldIgnoreSSL = ignoreSSL ?? this._samlPreferences.ignoreSSL;
		if (!url) throw new BadRequestError('Error fetching SAML Metadata, no Metadata URL set');
		try {
			const response = await this.outboundHttp
				.requests({
					useDefaultSsrfPolicy: 'unsafe', // The metadata URL is admin-configured and may point at an internal IdP, so SSRF protection is disabled.
				})
				.request({
					url,
					method: 'GET',
					skipSslCertificateValidation: shouldIgnoreSSL,
					returnFullResponse: true,
				});
			if (response.statusCode === 200 && response.body) {
				const xml = response.body as string;
				const validationResult = await this.validator.validateMetadata(xml);
				if (!validationResult) {
					throw new BadRequestError(`Data received from ${url} is not valid SAML metadata.`);
				}
				return xml;
			}
		} catch (error) {
			if (error instanceof BadRequestError) throw error;
			throw new BadRequestError(`Error fetching SAML Metadata from ${url}: ${error}`);
		}
		return;
	}

	async getAttributesFromLoginResponse(
		req: express.Request,
		binding: SamlLoginBinding,
		metadataOverride?: string,
		connectionTest = false,
	): Promise<{
		mapped: SamlUserAttributes;
		raw: Record<string, unknown>;
		/** The settings the response was checked with; absent means the in-memory settings. */
		prefs?: SamlPreferences;
	}> {
		// A connection test runs on the unsaved settings; a login runs on the trusted source.
		let prefs: SamlPreferences = this._samlPreferences;
		let provider: SamlProvider;
		if (metadataOverride) {
			provider = {
				resolve: async () => await this.createIdentityProviderFromMetadata(metadataOverride),
			};
		} else if (connectionTest) {
			provider = { resolve: () => this.getIdentityProviderInstance() };
		} else {
			const resolved = await this.resolveLoginSettings();
			prefs = resolved.prefs;
			provider = resolved.source ?? { resolve: () => this.getIdentityProviderInstance() };
		}
		if (!prefs.mapping)
			throw new BadRequestError('Error fetching SAML Attributes, no Attribute mapping set');
		await this.loadSamlify();
		const samlRequest: ESamlHttpRequest = {
			body: req.body,
			query: req.query,
		};
		let parsedSamlResponse;
		try {
			parsedSamlResponse = await this.samlDriver.verifyLoginResponse(
				provider,
				this.getServiceProviderInstance(),
				binding,
				samlRequest,
			);
		} catch (error) {
			if (error instanceof SamlResponseRejectedError) this.logRejectedResponse(error.reason);
			throw error;
		}
		const { attributes, missingAttributes, rawAttributes } = getMappedSamlAttributesFromFlowResult(
			parsedSamlResponse,
			prefs.mapping,
			{
				instanceRole: await this.provisioningService.getInstanceRoleClaimName(),
				projectRoles: await this.provisioningService.getProjectsRolesClaimName(),
			},
		);
		if (!attributes) {
			throw new AuthError('SAML Authentication failed. Invalid SAML response.');
		}
		if (missingAttributes.length > 0) {
			throw new AuthError(
				`SAML Authentication failed. Invalid SAML response (missing attributes: ${missingAttributes.join(
					', ',
				)}).`,
			);
		}
		return { mapped: attributes, raw: rawAttributes, prefs };
	}

	private logRejectedResponse(reason: string): void {
		const loggedReason = truncate(reason.replace(/\s+/g, ' '), 200);
		const expectedEntityId = getServiceProviderEntityId();
		const expectedAcsUrl = getServiceProviderReturnUrl();
		// The default text log format prints only the message, so the message holds the
		// values that an admin compares with the identity provider settings
		this.logger.warn(
			`SAML response was rejected (${loggedReason}). n8n expects Entity ID ${expectedEntityId} and ACS URL ${expectedAcsUrl}`,
			{ reason: loggedReason, expectedEntityId, expectedAcsUrl },
		);
	}

	/**
	 * Removes the SAML settings and resets the in-memory preferences. Called after the trusted
	 * source that held the SAML login is deleted, so the settings do not point at a missing source.
	 */
	async clearSettings(): Promise<void> {
		await this.reset();
		this._samlPreferences = { ...this._samlPreferences, metadata: '', metadataUrl: '' };
		this.identityProviderInstance = undefined;
		await this.broadcastReloadSAMLConfigurationCommand();
	}

	/**
	 * Disables SAML, switches to email based logins and deletes the SAML
	 * configuration from the database.
	 */
	async reset() {
		await setSamlLoginEnabled(false);
		await this.settingsRepository.delete({ key: SAML_PREFERENCES_DB_KEY });
		const store = this.trustedSourceStore();
		if (store) {
			const rows = await this.transactionRunner.run(
				{},
				async (ctx) => await store.removeSsoLoginExcept('saml', undefined, ctx),
			);
			await store.invalidateAfterSsoWrite({ rows });
		}
	}
}
