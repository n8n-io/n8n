import type { SamlPreferences } from '@n8n/api-types';
import { migrateToLatest, trustedSourceConfigSchemaFor } from '@n8n/inbound-auth';

import { fromSamlSettings, toSamlSettings } from '../saml-trusted-source';

const settings: SamlPreferences & { metadata: string } = {
	mapping: {
		email: 'mail',
		firstName: 'givenName',
		lastName: 'sn',
		userPrincipalName: 'upn',
		emailVerified: 'email_verified',
		n8nInstanceRole: 'n8n_instance_role',
		n8nProjectRoles: ['n8n_project_roles'],
	},
	metadata: '<md:EntityDescriptor entityID="https://idp.example.com"/>',
	metadataUrl: 'https://idp.example.com/metadata',
	ignoreSSL: true,
	loginBinding: 'post',
	loginEnabled: true,
	loginLabel: 'Company login',
	authnRequestsSigned: true,
	wantAssertionsSigned: false,
	wantMessageSigned: false,
	emailVerifiedRequired: true,
	signingPrivateKey: 'encrypted-signing-key',
	signingCertificate: 'signing-certificate',
	acsBinding: 'redirect',
	signatureConfig: {
		prefix: 'saml',
		location: { reference: '/samlp:Response/saml:Assertion', action: 'before' },
	},
	relayState: 'https://n8n.example.com/home',
};

const parse = (input: SamlPreferences & { metadata: string }) =>
	migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(fromSamlSettings(input)), {
		managedBy: 'admin',
	});

describe('fromSamlSettings', () => {
	it('puts every setting in the sso-login block and no SAML data in the authentication', () => {
		const config = parse(settings);

		expect(config.authentication).toEqual({ type: 'saml' });
		expect(config.surfaces).toEqual({ 'sso-login': {} });
		expect(config['sso-login']).toEqual({
			saml: {
				enabled: true,
				loginLabel: 'Company login',
				emailVerifiedRequired: true,
				relayState: 'https://n8n.example.com/home',
				mapping: settings.mapping,
				metadata: settings.metadata,
				metadataUrl: 'https://idp.example.com/metadata',
				ignoreSSL: true,
				loginBinding: 'post',
				acsBinding: 'redirect',
				authnRequestsSigned: true,
				wantAssertionsSigned: false,
				wantMessageSigned: false,
				signatureConfig: settings.signatureConfig,
				signingCertificate: 'signing-certificate',
				signingPrivateKey: 'encrypted-signing-key',
			},
		});
	});

	it('leaves out the metadata URL and the signing material that the settings hold as empty text', () => {
		const saml = parse({
			...settings,
			metadataUrl: '',
			signingPrivateKey: '',
			signingCertificate: '',
		})['sso-login']?.saml;

		expect(saml?.metadata).toBe(settings.metadata);
		expect(saml?.metadataUrl).toBeUndefined();
		expect(saml?.signingPrivateKey).toBeUndefined();
		expect(saml?.signingCertificate).toBeUndefined();
	});

	it('stores a disabled login when the settings have no login switch', () => {
		const { loginEnabled, ...withoutSwitch } = settings;

		expect(parse(withoutSwitch)['sso-login']?.saml?.enabled).toBe(false);
	});
});

describe('toSamlSettings', () => {
	it('gives back the settings that the source was made from', () => {
		expect(toSamlSettings(parse(settings))).toEqual(settings);
	});

	it('gives nothing for a source without the SAML login', () => {
		const config = migrateToLatest(
			trustedSourceConfigSchemaFor('admin').parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: { trigger: {} },
			}),
			{ managedBy: 'admin' },
		);

		expect(toSamlSettings(config)).toBeUndefined();
	});
});
