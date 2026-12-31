import { setupN8nV2Harness, testData } from './helpers';

const configuration = {
	mapping: {
		email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
		firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
		lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
		userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
		emailVerified: '',
		n8nInstanceRole: '',
		n8nProjectRoles: [],
	},
	metadata: '',
	metadataUrl: 'https://idp.example.com/metadata',
	ignoreSSL: false,
	loginBinding: 'redirect',
	loginEnabled: false,
	loginLabel: '',
	authnRequestsSigned: false,
	wantAssertionsSigned: true,
	wantMessageSigned: true,
	emailVerifiedRequired: false,
	signingPrivateKey: '',
	signingCertificate: '',
	acsBinding: 'post',
	signatureConfig: {
		prefix: 'ds',
		location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
	},
	relayState: '',
};

describe('N8nV2 SAML settings operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the full configuration with defaults for the fields that are not set',
			{
				resource: 'settingsSsoSaml',
				operation: 'updateSamlConfiguration',
				metadataUrl: 'https://idp.example.com/metadata',
			},
			[
				{
					method: 'put',
					path: '/settings/sso/saml',
					requestBody: configuration,
					statusCode: 200,
					responseBody: configuration,
				},
			],
			[configuration],
		),
	);
});
