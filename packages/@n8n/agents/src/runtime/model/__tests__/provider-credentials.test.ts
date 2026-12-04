import {
	PROVIDER_CREDENTIAL_SCHEMAS,
	hasAzureApiKey,
	hasAzureEntraToken,
	isAzureEntraCredential,
} from '../provider-credentials';

describe('n8n Router credential schema', () => {
	const schema = PROVIDER_CREDENTIAL_SCHEMAS['n8n-router'];
	const resolveTarget = async () => await Promise.resolve('openai/gpt-6-luna');
	const valid = { apiKey: 'jwt', baseURL: 'https://gw.example/v1', resolveTarget };

	it('accepts a token, a base URL and a target resolver', () => {
		expect(schema.safeParse(valid).success).toBe(true);
	});

	it('keeps the credential types the host can call', () => {
		const parsed = schema.parse({ ...valid, credentialTypes: ['openAiApi', 'anthropicApi'] });
		expect(parsed.credentialTypes).toEqual(['openAiApi', 'anthropicApi']);
		expect(parsed.resolveTarget).toBe(resolveTarget);
	});

	it.each([
		['the base URL', { apiKey: 'jwt', resolveTarget }],
		['the token', { baseURL: 'https://gw.example/v1', resolveTarget }],
		['an empty base URL', { apiKey: 'jwt', baseURL: '', resolveTarget }],
		['a target resolver', { apiKey: 'jwt', baseURL: 'https://gw.example/v1' }],
	])('rejects a credential without %s', (_name, creds) => {
		expect(schema.safeParse(creds).success).toBe(false);
	});
});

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
