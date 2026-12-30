import type { IdentityProviderInstance, ServiceProviderInstance } from 'samlify';
import { mock } from 'vitest-mock-extended';

import { SamlResponseVerifier, samlRejectionReasonOf } from '../saml/saml-response.verifier';
import { SamlValidator } from '../saml/saml-validator';

const identityProviderMetadata = (
	entityId: string,
	binding = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect',
) => `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">
	<md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
		<md:SingleSignOnService Binding="${binding}" Location="https://idp.example.com/sso"/>
	</md:IDPSSODescriptor>
</md:EntityDescriptor>`;

describe('SamlResponseVerifier', () => {
	const validator = new SamlValidator(mock());
	let verifier: SamlResponseVerifier;

	beforeEach(() => {
		verifier = new SamlResponseVerifier(validator);
	});

	describe('identityProviderFrom', () => {
		test('builds the identity provider of the metadata', async () => {
			const identityProvider = await verifier.identityProviderFrom(
				identityProviderMetadata('https://idp.example.com'),
			);

			expect(identityProvider.entityMeta.getEntityID()).toBe('https://idp.example.com');
		});

		test('refuses metadata that does not match the XML schema', async () => {
			await expect(
				verifier.identityProviderFrom('<md:EntityDescriptor xmlns:md="urn:unknown"/>'),
			).rejects.toThrow('Invalid SAML metadata');
		});

		test('refuses an identity provider that does not take the redirect binding', async () => {
			await expect(
				verifier.identityProviderFrom(
					identityProviderMetadata(
						'https://idp.example.com',
						'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST',
					),
				),
			).rejects.toThrow('Invalid SAML metadata: only SAML redirect binding is supported.');
		});
	});

	describe('trustedSourceIdentityProvider', () => {
		test('builds the identity provider again only when the metadata changes', async () => {
			const build = vi.spyOn(verifier, 'identityProviderFrom');
			const first = identityProviderMetadata('https://idp.example.com');
			const rotated = identityProviderMetadata('https://rotated.example.com');

			const a = await verifier.trustedSourceIdentityProvider(first);
			const b = await verifier.trustedSourceIdentityProvider(first);
			const c = await verifier.trustedSourceIdentityProvider(rotated);

			expect(b).toBe(a);
			expect(c.entityMeta.getEntityID()).toBe('https://rotated.example.com');
			expect(build.mock.calls).toEqual([[first], [rotated]]);
		});

		test('refuses a trusted source without metadata', async () => {
			await expect(verifier.trustedSourceIdentityProvider(undefined)).rejects.toThrow(
				'Invalid SAML metadata: the trusted source has no metadata',
			);
		});
	});

	describe('verify', () => {
		test('gives the response that the service provider parsed', async () => {
			const identityProvider = mock<IdentityProviderInstance>();
			const serviceProvider = mock<ServiceProviderInstance>();
			const parsed = { samlContent: '<samlp:Response/>', extract: { nameID: 'user' } };
			serviceProvider.parseLoginResponse.mockResolvedValue(parsed);
			const request = { body: { SAMLResponse: 'response' }, query: {} };

			const result = await verifier.verify({
				identityProvider,
				serviceProvider,
				binding: 'post',
				request,
			});

			expect(result).toBe(parsed);
			expect(serviceProvider.parseLoginResponse).toHaveBeenCalledWith(
				identityProvider,
				'post',
				request,
			);
		});

		test('refuses a response that does not match the XML schema of the SAML protocol', async () => {
			const samlify = await import('samlify');
			const identityProvider = await verifier.identityProviderFrom(
				identityProviderMetadata('https://idp.example.com'),
			);
			// Another schema check that accepts each document. The verifier must set its own.
			samlify.setSchemaValidator({ validate: async () => await Promise.resolve('accepted') });
			const serviceProvider = samlify.ServiceProvider({
				entityID: 'http://localhost:5678/rest/sso/saml/metadata',
				assertionConsumerService: [
					{
						Binding: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST',
						Location: 'http://localhost:5678/rest/sso/saml/acs',
					},
				],
			});
			const response = Buffer.from(
				'<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"><samlp:Unknown/></samlp:Response>',
			).toString('base64');

			await expect(
				verifier.verify({
					identityProvider,
					serviceProvider,
					binding: 'post',
					request: { body: { SAMLResponse: response }, query: {} },
				}),
			).rejects.toThrow('Invalid SAML metadata');
		});

		test('gives the reason of the service provider when it refuses the response', async () => {
			const serviceProvider = mock<ServiceProviderInstance>();
			// The SAML library rejects with a string.
			serviceProvider.parseLoginResponse.mockRejectedValue('ERR_UNMATCH_ISSUER');

			const refused = await verifier
				.verify({
					identityProvider: mock<IdentityProviderInstance>(),
					serviceProvider,
					binding: 'redirect',
					request: { body: {}, query: { SAMLResponse: 'response' } },
				})
				.then(
					() => undefined,
					(error: unknown) => error,
				);

			expect(samlRejectionReasonOf(refused)).toBe('ERR_UNMATCH_ISSUER');
		});
	});

	describe('samlRejectionReasonOf', () => {
		test('gives the message of an error and the text of a string', () => {
			expect(samlRejectionReasonOf(new Error('Invalid SAML metadata'))).toBe(
				'Invalid SAML metadata',
			);
			expect(samlRejectionReasonOf('FAILED_TO_VERIFY_SIGNATURE')).toBe(
				'FAILED_TO_VERIFY_SIGNATURE',
			);
		});
	});
});
