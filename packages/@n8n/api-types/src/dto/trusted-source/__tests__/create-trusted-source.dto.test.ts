import { CreateTrustedSourceDto } from '../create-trusted-source.dto';

const config = {
	version: 1,
	authentication: { type: 'oauth2' },
	surfaces: { 'public-api': {} },
};

const request = (overrides: Record<string, unknown> = {}) => ({
	name: 'Acme',
	issuer: 'https://acme.example.com',
	config,
	...overrides,
});

describe('CreateTrustedSourceDto', () => {
	test('parses a minimal request and fills the config defaults', () => {
		const result = CreateTrustedSourceDto.safeParse(request());

		expect(result.success).toBe(true);
		expect(result.data?.config.identity.subject).toBe('binding');
	});

	test('keeps the missingTokenType that the config sets', () => {
		const result = CreateTrustedSourceDto.safeParse(
			request({
				config: {
					...config,
					authentication: { type: 'oauth2', missingTokenType: 'accept-unless-id-token' },
				},
			}),
		);

		expect(result.error?.issues).toBeUndefined();
		expect(result.data?.config.authentication).toMatchObject({
			type: 'oauth2',
			missingTokenType: 'accept-unless-id-token',
		});
	});

	test('keeps the kind that the claim mapping sets', () => {
		const kind = "={{ $claims.machine === true ? 'service' : 'person' }}";

		const result = CreateTrustedSourceDto.safeParse(
			request({ config: { ...config, identity: { claimMapping: { kind } } } }),
		);

		expect(result.error?.issues).toBeUndefined();
		expect(result.data?.config.identity.claimMapping).toHaveProperty('kind', kind);
	});

	test('keeps the path of an issue raised by the config schema', () => {
		const result = CreateTrustedSourceDto.safeParse(
			request({ config: { ...config, identity: { subject: 'n8n-user-id' } } }),
		);

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]).toMatchObject({ path: ['config', 'identity', 'subject'] });
	});

	test.each([
		{
			name: 'the sso-login surface',
			config: { ...config, surfaces: { 'sso-login': {} } },
			path: ['config', 'surfaces', 'sso-login'],
		},
		{
			name: 'the sso-login block',
			config: {
				...config,
				version: 3,
				'sso-login': {
					oidc: {
						enabled: true,
						discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
						clientId: 'sso-client',
						clientSecret: 'sso-secret',
					},
				},
			},
			path: ['config', 'sso-login'],
		},
	])('refuses $name, which only the SSO settings write', ({ config: input, path }) => {
		const result = CreateTrustedSourceDto.safeParse(request({ config: input }));

		expect(result.success).toBe(false);
		expect(result.error?.issues).toContainEqual(
			expect.objectContaining({
				path,
				message: expect.stringContaining('not the trusted-sources API'),
			}),
		);
	});

	test.each([
		{ name: 'at the top level', config: { ...config, typo: true }, path: ['config'] },
		{
			name: 'named like a prototype member',
			config: { ...config, constructor: true },
			path: ['config'],
			key: 'constructor',
		},
		{
			name: 'in a nested block',
			config: { ...config, identity: { typo: true } },
			path: ['config', 'identity'],
		},
		{
			name: 'in an array item',
			config: {
				...config,
				identity: {
					roleMapping: {
						mode: 'continuous',
						fallbackInstanceRole: 'global:member',
						instanceRoleRules: [
							{ id: 'r1', expression: 'true', role: 'global:admin', enabled: true, typo: true },
						],
					},
				},
			},
			path: ['config', 'identity', 'roleMapping', 'instanceRoleRules', 0],
		},
	])('refuses an unknown config key $name', ({ config, path, key = 'typo' }) => {
		const result = CreateTrustedSourceDto.safeParse(request({ config }));

		expect(result.success).toBe(false);
		expect(result.error?.issues[0]).toMatchObject({
			code: 'unrecognized_keys',
			keys: [key],
			path,
		});
	});
});
