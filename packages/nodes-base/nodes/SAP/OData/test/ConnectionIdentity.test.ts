import type { IExecuteFunctions } from 'n8n-workflow';
import { connectionIdentity, getSapCredentialInfo } from '../helpers/CredentialResolver';

const STORED = {
	host: 'https://sap.example.com',
	authentication: 'basicAuth',
	username: 'user',
	password: 'secret',
	sapClient: '100',
};

function context(
	stored: Record<string, unknown> = STORED,
	credentialId = 'cred-1',
	advancedOptions: Record<string, unknown> = {},
) {
	const getCredentials = vi.fn().mockResolvedValue(stored);
	const ctx = {
		getNode: () => ({
			name: 'SAP OData',
			credentials: { sapODataApi: { id: credentialId, name: 'SAP' } },
		}),
		getNodeParameter: (name: string, _index: number, fallback: unknown) =>
			name === 'advancedOptions' ? advancedOptions : fallback,
		getCredentials,
	} as unknown as IExecuteFunctions;
	return { ctx, getCredentials };
}

describe('getSapCredentialInfo', () => {
	// A credential field can be an expression that resolves per item
	it('reads the credential once for each context and item', async () => {
		const { ctx, getCredentials } = context();
		const first = await getSapCredentialInfo(ctx, 0);
		await getSapCredentialInfo(ctx, 0);
		await getSapCredentialInfo(ctx, 7);
		await Promise.all([getSapCredentialInfo(ctx, 1), getSapCredentialInfo(ctx, 1)]);
		expect(getCredentials).toHaveBeenCalledTimes(3);
		expect(getCredentials.mock.calls.map(([, item]) => item)).toEqual([0, 7, 1]);
		expect(first.credentials.host).toBe(STORED.host);
	});

	it('reads again for another context', async () => {
		const a = context();
		const b = context();
		await getSapCredentialInfo(a.ctx);
		await getSapCredentialInfo(b.ctx);
		expect(a.getCredentials).toHaveBeenCalledTimes(1);
		expect(b.getCredentials).toHaveBeenCalledTimes(1);
	});

	it('merges the connection options of each item into the stored credential', async () => {
		const options: Record<string, unknown> = { sapLanguage: 'DE' };
		const { ctx } = context(STORED, 'cred-1', options);
		expect((await getSapCredentialInfo(ctx, 0)).credentials.sapLanguage).toBe('DE');
		options.sapLanguage = 'FR';
		expect((await getSapCredentialInfo(ctx, 1)).credentials.sapLanguage).toBe('FR');
	});

	it('does not keep a failed read', async () => {
		const { ctx, getCredentials } = context();
		getCredentials.mockRejectedValueOnce(new Error('Credentials not found'));
		await expect(getSapCredentialInfo(ctx)).rejects.toThrow('Credentials not found');
		expect((await getSapCredentialInfo(ctx)).credentials.username).toBe('user');
		expect(getCredentials).toHaveBeenCalledTimes(2);
	});
});

describe('connectionIdentity', () => {
	async function identity(stored: Record<string, unknown> = STORED, credentialId = 'cred-1') {
		const { ctx } = context(stored, credentialId);
		return connectionIdentity(ctx, await getSapCredentialInfo(ctx));
	}

	it('is the same for the same credential and host', async () => {
		expect(await identity()).toBe(await identity());
		expect(await identity({ ...STORED, host: 'https://SAP.example.com/' })).toBe(await identity());
	});

	it('does not depend on the password', async () => {
		expect(await identity({ ...STORED, password: 'other' })).toBe(await identity());
	});

	it.each([
		['another credential id', STORED, 'cred-2'],
		['another host', { ...STORED, host: 'https://other.example.com' }, 'cred-1'],
		['another client', { ...STORED, sapClient: '200' }, 'cred-1'],
		['another user', { ...STORED, username: 'other' }, 'cred-1'],
		['an API key', { ...STORED, authentication: 'apiKey', apiKey: 'k' }, 'cred-1'],
	])('differs for %s', async (_label, stored, credentialId) => {
		expect(await identity(stored, credentialId)).not.toBe(await identity());
	});

	describe('OAuth2', () => {
		const OAUTH = { host: 'https://sap.example.com', oauthTokenData: { access_token: 'token-a' } };

		async function oauthIdentity(stored: Record<string, unknown>) {
			const getCredentials = vi.fn().mockResolvedValue(stored);
			const ctx = {
				getNode: () => ({
					name: 'SAP OData',
					parameters: { authentication: 'sapODataOAuth2Api' },
					credentials: { sapODataOAuth2Api: { id: 'cred-1', name: 'SAP' } },
				}),
				getNodeParameter: (name: string, _index: number, fallback: unknown) =>
					name === 'authentication' ? 'sapODataOAuth2Api' : fallback,
				getCredentials,
			} as unknown as IExecuteFunctions;
			return connectionIdentity(ctx, await getSapCredentialInfo(ctx));
		}

		// An End-user credential keeps one id but resolves to each user's own token
		it('differs for another user of the same credential', async () => {
			expect(
				await oauthIdentity({ ...OAUTH, oauthTokenData: { access_token: 'token-b' } }),
			).not.toBe(await oauthIdentity(OAUTH));
		});
	});

	it('does not contain a credential value', async () => {
		const value = await identity({ ...STORED, authentication: 'apiKey', apiKey: 'topsecretkey' });
		expect(value).toMatch(/^[0-9a-f]{16}$/);
	});
});

describe('credential resolved per item', () => {
	it('gives each item the credential n8n resolves for it', async () => {
		const getCredentials = vi.fn(async (_type: string, item: number) => ({
			host: `https://sap${item}.example.com`,
		}));
		const ctx = {
			getCredentials,
			getNodeParameter: vi.fn((_name: string, _i: number, fallback: unknown) => fallback),
			getNode: () => ({ name: 'SAP OData', parameters: {} }),
		} as unknown as IExecuteFunctions;

		expect((await getSapCredentialInfo(ctx, 0)).credentials.host).toBe('https://sap0.example.com');
		expect((await getSapCredentialInfo(ctx, 1)).credentials.host).toBe('https://sap1.example.com');
	});
});
