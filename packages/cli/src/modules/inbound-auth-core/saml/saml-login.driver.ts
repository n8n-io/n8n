import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { AuthError, UnexpectedError } from '@n8n/errors';
import { samlProviderOf, type TrustedSource } from '@n8n/inbound-auth';
import type { IdentityProviderInstance, ServiceProviderInstance } from 'samlify';
import type { ESamlHttpRequest } from 'samlify/types/src/entity';
import type { FlowResult } from 'samlify/types/src/flow';

import { InvalidSamlMetadataError } from './invalid-saml-metadata.error';
import { SamlValidator } from './saml-validator';

export type SamlLoginBinding = 'redirect' | 'post';

/**
 * The identity provider a login is checked against: a source that holds the SAML login, or a
 * provider the caller builds (a connection test, or the settings row when the flag is off).
 */
export type SamlProvider =
	| TrustedSource
	| { resolve: () => IdentityProviderInstance | Promise<IdentityProviderInstance> };

/** The SAML library refused the response. `reason` is the library's message, untruncated. */
export class SamlResponseRejectedError extends AuthError {
	constructor(readonly reason: string) {
		super(`SAML Authentication failed. Could not parse SAML response. ${reason}`);
	}
}

/**
 * The SAML implementation of the trusted-source layer. A SAML source holds the identity
 * provider's metadata; this driver turns it into the provider the SAML library checks a login
 * response against: the response schema, the signature with the provider's certificate, the
 * issuer, and the audience and destination of n8n's own service provider. The SSO module owns
 * that service provider and the flow around it.
 */
@Service()
export class SamlLoginDriver {
	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	private samlify: typeof import('samlify') | undefined;

	/** One provider per metadata document, so a login sees the metadata the source holds now. */
	private cached: { metadata: string; provider: IdentityProviderInstance } | undefined;

	private readonly logger: Logger;

	constructor(
		private readonly validator: SamlValidator,
		logger: Logger,
	) {
		this.logger = logger.scoped('inbound-auth');
	}

	/** Loads the SAML library once and points its schema check at the validator. */
	async init(): Promise<void> {
		await this.validator.init();
		this.samlify ??= await import('samlify');
		this.samlify.setSchemaValidator({
			validate: async (response: string) => {
				if (!(await this.validator.validateResponse(response))) {
					throw new InvalidSamlMetadataError();
				}
			},
		});
	}

	async validateMetadata(metadata: string): Promise<boolean> {
		await this.init();
		return await this.validator.validateMetadata(metadata);
	}

	/** The entity id the metadata declares: the issuer of the source that holds it. */
	entityIdOf(metadata: string): string | undefined {
		return /\bentityID\s*=\s*"([^"]+)"/.exec(metadata)?.[1];
	}

	/**
	 * The provider built from `metadata`. Sync, as the login request path expects; `init()` must
	 * have run. Throws when the metadata is empty or names no redirect binding.
	 */
	identityProviderFor(metadata: string, forceRecreate = false): IdentityProviderInstance {
		if (this.samlify === undefined) throw new UnexpectedError('Samlify is not initialized');
		if (!metadata) {
			throw new InvalidSamlMetadataError(
				'No IdP metadata configured. Please provide valid identity provider metadata.',
			);
		}
		if (forceRecreate || this.cached?.metadata !== metadata) {
			this.cached = { metadata, provider: this.samlify.IdentityProvider({ metadata }) };
		}
		this.validator.validateIdentityProvider(this.cached.provider);
		return this.cached.provider;
	}

	/** A provider from metadata that is not stored (a connection test): validated first. */
	async identityProviderFromMetadata(metadata: string): Promise<IdentityProviderInstance> {
		await this.init();
		if (!(await this.validator.validateMetadata(metadata))) throw new InvalidSamlMetadataError();
		if (this.samlify === undefined) throw new UnexpectedError('Samlify is not initialized');
		const provider = this.samlify.IdentityProvider({ metadata });
		this.validator.validateIdentityProvider(provider);
		return provider;
	}

	/** The provider for a source that holds the SAML login. Throws when it holds none. */
	identityProviderOfSource(source: TrustedSource): IdentityProviderInstance {
		const provider = samlProviderOf(source.config);
		if (!provider) {
			throw new UnexpectedError(`Trusted source "${source.id}" holds no SAML login`);
		}
		return this.identityProviderFor(provider.metadata);
	}

	private async identityProviderOf(provider: SamlProvider): Promise<IdentityProviderInstance> {
		if ('resolve' in provider) return await provider.resolve();
		return this.identityProviderOfSource(provider);
	}

	/**
	 * Checks a login response against `provider` and returns what the library extracted.
	 * @throws SamlResponseRejectedError when the library refuses the response
	 */
	async verifyLoginResponse(
		provider: SamlProvider,
		serviceProvider: ServiceProviderInstance,
		binding: SamlLoginBinding,
		request: ESamlHttpRequest,
	): Promise<FlowResult> {
		await this.init();
		let result: FlowResult;
		try {
			const identityProvider = await this.identityProviderOf(provider);
			result = await serviceProvider.parseLoginResponse(identityProvider, binding, request);
		} catch (error) {
			// The library rejects with a string at times.
			throw new SamlResponseRejectedError(error instanceof Error ? error.message : String(error));
		}
		if ('config' in provider) {
			this.logger.debug('SAML login verified through the trusted source', {
				id: provider.id,
				issuer: provider.issuer,
			});
		}
		return result;
	}
}
