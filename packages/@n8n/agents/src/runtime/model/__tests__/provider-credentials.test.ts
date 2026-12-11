import {
	PROVIDER_CREDENTIAL_SCHEMAS,
	hasAzureApiKey,
	hasAzureEntraToken,
	isAzureEntraCredential,
} from '../provider-credentials';

describe('azure-openai auth predicates', () => {
	describe('hasAzureApiKey', () => {
		it('treats a non-empty string as present', () => {
			expect(hasAzureApiKey({ apiKey: 'az-key' })).toBe(true);
		});

		it('treats a whitespace-only string as absent', () => {
			expect(hasAzureApiKey({ apiKey: '   ' })).toBe(false);
		});

		it('treats undefined / non-string as absent', () => {
			expect(hasAzureApiKey({})).toBe(false);
			expect(hasAzureApiKey({ apiKey: undefined })).toBe(false);
			expect(hasAzureApiKey({ apiKey: 123 })).toBe(false);
		});
	});

	describe('hasAzureEntraToken', () => {
		it('treats a stored access_token as Entra', () => {
			expect(hasAzureEntraToken({ oauthTokenData: { access_token: 'stored-token' } })).toBe(true);
		});

		it('treats an oauthTokenData object without access_token as not Entra', () => {
			expect(hasAzureEntraToken({ oauthTokenData: {} })).toBe(false);
		});

		it('treats undefined / non-object oauthTokenData as not Entra', () => {
			expect(hasAzureEntraToken({})).toBe(false);
			expect(hasAzureEntraToken({ oauthTokenData: undefined })).toBe(false);
			expect(hasAzureEntraToken({ oauthTokenData: 'not-an-object' })).toBe(false);
		});
	});

	describe('isAzureEntraCredential', () => {
		it('is Entra when no usable apiKey and a stored access_token', () => {
			expect(isAzureEntraCredential({ oauthTokenData: { access_token: 'stored-token' } })).toBe(
				true,
			);
		});

		it('is not Entra when a usable apiKey is present even with a stored token', () => {
			expect(
				isAzureEntraCredential({
					apiKey: 'az-key',
					oauthTokenData: { access_token: 'stored-token' },
				}),
			).toBe(false);
		});

		it('is Entra from raw client-credentials fields without a stored token', () => {
			expect(
				isAzureEntraCredential({
					clientId: 'client',
					accessTokenUrl: 'https://login.microsoftonline.com/t/oauth2/token',
				}),
			).toBe(true);
		});

		it('is Entra from mapped oauth fields without a stored token', () => {
			expect(
				isAzureEntraCredential({
					oauthClientId: 'client',
					oauthAccessTokenUrl: 'https://login.microsoftonline.com/t/oauth2/token',
				}),
			).toBe(true);
		});

		it('schema accepts an Entra credential with no stored token', () => {
			const result = PROVIDER_CREDENTIAL_SCHEMAS['azure-openai'].safeParse({
				endpointType: 'foundry',
				baseURL: 'https://x.services.ai.azure.com/openai/v1',
				oauthClientId: 'client',
				oauthClientSecret: 'secret',
				oauthAccessTokenUrl: 'https://login.microsoftonline.com/t/oauth2/token',
			});
			expect(result.success).toBe(true);
		});

		it('schema rejects a tokenless Entra credential missing the client secret', () => {
			const result = PROVIDER_CREDENTIAL_SCHEMAS['azure-openai'].safeParse({
				endpointType: 'foundry',
				baseURL: 'https://x.services.ai.azure.com/openai/v1',
				oauthClientId: 'client',
				oauthAccessTokenUrl: 'https://login.microsoftonline.com/t/oauth2/token',
			});
			expect(result.success).toBe(false);
			expect(JSON.stringify(result.error?.issues)).toContain(
				'clientSecret is required for Entra OAuth2',
			);
		});

		it('schema rejects a tokenless Entra credential missing the token URL', () => {
			const result = PROVIDER_CREDENTIAL_SCHEMAS['azure-openai'].safeParse({
				endpointType: 'foundry',
				baseURL: 'https://x.services.ai.azure.com/openai/v1',
				oauthClientId: 'client',
				oauthClientSecret: 'secret',
			});
			expect(result.success).toBe(false);
			expect(JSON.stringify(result.error?.issues)).toContain(
				'accessTokenUrl is required for Entra OAuth2',
			);
		});

		it('is not Entra when apiKey is whitespace-only and no token is stored', () => {
			expect(isAzureEntraCredential({ apiKey: '   ' })).toBe(false);
		});
	});
});

describe('aws-bedrock credential region', () => {
	const parse = (region: string) =>
		PROVIDER_CREDENTIAL_SCHEMAS['aws-bedrock'].safeParse({
			region,
			accessKeyId: 'id',
			secretAccessKey: 'secret',
		}).success;

	it.each(['us-east-1', 'eu-central-1', 'us-gov-west-1', 'ap-southeast-2'])('accepts %s', (r) => {
		expect(parse(r)).toBe(true);
	});

	it.each(['attacker.example/', '127.0.0.1.nip.io:9443/', 'us-east-1.evil.com'])(
		'rejects %s',
		(r) => {
			expect(parse(r)).toBe(false);
		},
	);
});

describe('aws-bedrock credential sign-in', () => {
	const schema = PROVIDER_CREDENTIAL_SCHEMAS['aws-bedrock'];
	const credentialProvider = async () =>
		await Promise.resolve({ accessKeyId: 'id', secretAccessKey: 'secret' });
	const messages = (input: Record<string, unknown>) =>
		schema.safeParse({ region: 'us-east-1', ...input }).error?.issues.map((i) => i.message);

	it.each([
		{ name: 'an access key ID', keys: { accessKeyId: 'id' } },
		{ name: 'a session token', keys: { sessionToken: 'token' } },
	])('rejects a credential provider together with $name', ({ keys }) => {
		expect(messages({ credentialProvider, ...keys })).toEqual([
			'Use only one of AWS access keys or a credentialProvider',
		]);
	});

	it('rejects a config with neither static keys nor a credential provider', () => {
		expect(messages({ accessKeyId: '', secretAccessKey: ' ' })).toEqual([
			'AWS accessKeyId is required',
			'AWS secretAccessKey is required',
		]);
	});

	it('rejects static keys without a secret access key', () => {
		expect(messages({ accessKeyId: 'id' })).toEqual(['AWS secretAccessKey is required']);
	});

	it('rejects a credential provider that is not a function', () => {
		expect(messages({ credentialProvider: { accessKeyId: 'id' } })).toContain('Invalid input');
	});
});
