import { Service } from '@n8n/di';
import type { IdentityProviderInstance, ServiceProviderInstance } from 'samlify';
import type { ESamlHttpRequest } from 'samlify/types/src/entity';
import type { FlowResult } from 'samlify/types/src/flow';

import { InvalidSamlMetadataError } from './invalid-saml-metadata.error';
import { SamlValidator } from './saml-validator';

/** The binding that carries a SAML login response to n8n. */
export type SamlResponseBinding = 'post' | 'redirect';

/** The text of an error that the SAML library gives. The library can reject with a string. */
export const samlRejectionReasonOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/**
 * Checks SAML login responses for the trusted-source layer. A response must match the XML schema
 * of the SAML protocol and have a valid signature of the identity provider. Its issuer, audience,
 * destination and validity time must match, and no earlier login can use the same assertion.
 * The SAML module gives the service provider and maps the attributes of an accepted response.
 */
@Service()
export class SamlResponseVerifier {
	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	private samlify: typeof import('samlify') | undefined;

	/** The identity provider of the trusted source, with the metadata it was made from. */
	private trustedSourceProvider:
		| { metadata: string; instance: IdentityProviderInstance }
		| undefined;

	constructor(private readonly validator: SamlValidator) {}

	/**
	 * Loads the SAML library and sets the XML schema check that the library runs on each response
	 * before it reads the response. The library keeps one schema check for the process.
	 */
	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	async init(): Promise<typeof import('samlify')> {
		if (this.samlify === undefined) {
			await this.validator.init();
			this.samlify = await import('samlify');
		}
		this.samlify.setSchemaValidator({
			validate: async (response: string) => {
				const valid = await this.validator.validateResponse(response);
				if (!valid) {
					throw new InvalidSamlMetadataError();
				}
			},
		});
		return this.samlify;
	}

	/**
	 * Builds an identity provider from its metadata. The metadata must match the XML schema, and
	 * the identity provider must take login requests with the redirect binding.
	 */
	async identityProviderFrom(metadata: string): Promise<IdentityProviderInstance> {
		const samlify = await this.init();
		const validationResult = await this.validator.validateMetadata(metadata);
		if (!validationResult) {
			throw new InvalidSamlMetadataError();
		}
		const identityProvider = samlify.IdentityProvider({ metadata });
		this.validator.validateIdentityProvider(identityProvider);
		return identityProvider;
	}

	/**
	 * The identity provider of the trusted source that holds the SAML login. Built again only when
	 * the metadata of the source changes.
	 */
	async trustedSourceIdentityProvider(
		metadata: string | undefined,
	): Promise<IdentityProviderInstance> {
		if (!metadata) throw new InvalidSamlMetadataError('the trusted source has no metadata');
		if (this.trustedSourceProvider?.metadata !== metadata) {
			this.trustedSourceProvider = {
				metadata,
				instance: await this.identityProviderFrom(metadata),
			};
		}
		return this.trustedSourceProvider.instance;
	}

	/**
	 * Checks a login response against the identity provider and the service provider, and gives
	 * the parsed response. Rejects with the reason of the SAML library: `samlRejectionReasonOf`
	 * gives its text.
	 */
	async verify({
		identityProvider,
		serviceProvider,
		binding,
		request,
	}: {
		identityProvider: IdentityProviderInstance;
		serviceProvider: ServiceProviderInstance;
		binding: SamlResponseBinding;
		request: ESamlHttpRequest;
	}): Promise<FlowResult> {
		// The schema check must be set before the library reads the response.
		await this.init();
		return await serviceProvider.parseLoginResponse(identityProvider, binding, request);
	}
}
