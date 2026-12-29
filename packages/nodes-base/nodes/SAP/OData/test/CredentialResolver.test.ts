import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { getSapCredentialInfo, resolveSapCredentialType } from '../helpers/CredentialResolver';

function executeContext(authentication?: unknown, throwOnParam = false): IExecuteFunctions {
	return {
		getInputData: () => [{ json: {} }],
		getNodeParameter: vi.fn((name: string, _index: number, fallback?: unknown) => {
			if (throwOnParam) throw new Error('Parameter "authentication" not found');
			if (name === 'authentication') return authentication ?? fallback;
			return fallback;
		}),
		getCredentials: vi.fn().mockResolvedValue({ host: 'https://sap.example.com' }),
	} as unknown as IExecuteFunctions;
}

function loadOptionsContext(authentication?: unknown): ILoadOptionsFunctions {
	return {
		getCurrentNodeParameter: vi.fn((name: string) =>
			name === 'authentication' ? authentication : undefined,
		),
		getCredentials: vi.fn().mockResolvedValue({ host: 'https://sap.example.com' }),
	} as unknown as ILoadOptionsFunctions;
}

describe('parameter signatures per context', () => {
	it('reads with (name, itemIndex, fallback) in execution contexts', () => {
		const context = executeContext('sapODataOAuth2Api');
		resolveSapCredentialType(context);
		expect(context.getNodeParameter).toHaveBeenCalledWith('authentication', 0, 'sapODataApi');
	});
});

describe('resolveSapCredentialType', () => {
	it('returns the OAuth2 type when authentication is oauth2', () => {
		expect(resolveSapCredentialType(executeContext('sapODataOAuth2Api'))).toBe('sapODataOAuth2Api');
	});

	it('returns the basic type for basicAuth', () => {
		expect(resolveSapCredentialType(executeContext('sapODataApi'))).toBe('sapODataApi');
	});

	it('reads via getCurrentNodeParameter in load-options contexts', () => {
		expect(resolveSapCredentialType(loadOptionsContext('sapODataOAuth2Api'))).toBe(
			'sapODataOAuth2Api',
		);
		expect(resolveSapCredentialType(loadOptionsContext('sapODataApi'))).toBe('sapODataApi');
	});

	it('falls back to the basic type when the parameter is missing', () => {
		expect(resolveSapCredentialType(executeContext(undefined))).toBe('sapODataApi');
		expect(resolveSapCredentialType(loadOptionsContext(undefined))).toBe('sapODataApi');
	});

	it('falls back to the basic type when reading the parameter throws (trigger hooks)', () => {
		expect(resolveSapCredentialType(executeContext('sapODataOAuth2Api', true))).toBe('sapODataApi');
	});

	it('does not match trigger authentication values like hmacSignature', () => {
		expect(resolveSapCredentialType(executeContext('hmacSignature'))).toBe('sapODataApi');
	});
});

describe('getSapCredentialInfo', () => {
	it('fetches the OAuth2 credential when configured', async () => {
		const context = executeContext('sapODataOAuth2Api');
		const info = await getSapCredentialInfo(context);
		expect(info.credentialType).toBe('sapODataOAuth2Api');
		expect(info.isOAuth2).toBe(true);
		expect(context.getCredentials).toHaveBeenCalledWith('sapODataOAuth2Api', 0);
	});

	it('fetches the basic credential by default', async () => {
		const context = executeContext('sapODataApi');
		const info = await getSapCredentialInfo(context);
		expect(info.credentialType).toBe('sapODataApi');
		expect(info.isOAuth2).toBe(false);
		expect(context.getCredentials).toHaveBeenCalledWith('sapODataApi', 0);
	});
});
