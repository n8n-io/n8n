import { setupN8nV2Harness, testData } from './helpers';

const configuration = {
	clientId: 'n8n-client',
	clientSecret: 'n8n-client-secret',
	discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
	loginEnabled: false,
	prompt: 'select_account',
	authenticationContextClassReference: [],
	additionalScopes: '',
	emailVerifiedRequired: false,
	rpInitiatedLogoutEnabled: false,
};

describe('N8nV2 OIDC settings operations', () => {
	const harness = setupN8nV2Harness();

	harness.setupTest(
		testData(
			'should send the full configuration with defaults for the fields that are not set',
			{
				resource: 'settingsSsoOidc',
				operation: 'setOidcConfiguration',
				clientId: 'n8n-client',
				clientSecret: 'n8n-client-secret',
				discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
			},
			[
				{
					method: 'put',
					path: '/settings/sso/oidc',
					requestBody: configuration,
					statusCode: 200,
					responseBody: configuration,
				},
			],
			[configuration],
		),
	);
});
