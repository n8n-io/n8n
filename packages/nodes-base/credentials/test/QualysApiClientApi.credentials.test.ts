import type { IHttpRequestHelper, IHttpRequestOptions } from 'n8n-workflow';

import { QualysApiClientApi } from '../QualysApiClientApi.credentials';

describe('QualysApiClientApi Credential', () => {
	const credential = new QualysApiClientApi();

	const helperReturning = (response: unknown) => {
		const httpRequest = vi.fn().mockResolvedValue(response);
		return { httpRequest, helper: { helpers: { httpRequest } } as unknown as IHttpRequestHelper };
	};

	it('should hold an expirable token, the platform and the API client fields', () => {
		const names = credential.properties.map((property) => property.name);
		const token = credential.properties.find((property) => property.name === 'accessToken');

		expect(credential.name).toBe('qualysApiClientApi');
		expect(names).toEqual([
			'accessToken',
			'pod',
			'baseUrl',
			'platformUrl',
			'clientGrant',
			'clientId',
			'clientSecret',
			'requestedWith',
		]);
		expect(token?.type).toBe('hidden');
		expect(token?.typeOptions?.expirable).toBe(true);
	});

	it('should get a token with the client ID and secret as headers', async () => {
		const { httpRequest, helper } = helperReturning({ statusCode: 200, body: ' jwt-token\n' });

		const result = await credential.preAuthentication.call(helper, {
			pod: 'eu2',
			clientGrant: 'oidc',
			clientId: ' id ',
			clientSecret: 'secret',
		});

		const [options] = httpRequest.mock.calls[0] as [IHttpRequestOptions];
		expect(String(options.url)).toBe('https://gateway.qg2.apps.qualys.eu/auth/oidc');
		expect(options.method).toBe('POST');
		expect(options.headers).toMatchObject({ clientId: 'id', clientSecret: 'secret' });
		expect(result).toEqual({ accessToken: 'jwt-token' });
	});

	it('should use the custom gateway URL', async () => {
		const { httpRequest, helper } = helperReturning({ statusCode: 200, body: 'jwt-token' });

		await credential.preAuthentication.call(helper, {
			pod: 'custom',
			baseUrl: 'gateway.example.com',
			clientId: 'id',
			clientSecret: 'secret',
		});

		const [options] = httpRequest.mock.calls[0] as [IHttpRequestOptions];
		expect(String(options.url)).toBe('https://gateway.example.com/auth/oidc');
	});

	it('should fail with the message Qualys returned', async () => {
		const { helper } = helperReturning({ statusCode: 401, body: 'Invalid client credentials' });

		await expect(
			credential.preAuthentication.call(helper, {
				pod: 'us1',
				clientId: 'id',
				clientSecret: 'wrong',
			}),
		).rejects.toThrow('Qualys authentication failed: Invalid client credentials');
	});

	it('should send the stored token as a bearer token', () => {
		expect(credential.authenticate).toMatchObject({
			type: 'generic',
			properties: { headers: { Authorization: '=Bearer {{$credentials.accessToken}}' } },
		});
	});

	it('should test the credential against the client token endpoint', () => {
		expect(credential.test.request.method).toBe('POST');
		expect(credential.test.request.url).toBe("={{ '/auth/' + $credentials.clientGrant }}");
		expect(credential.test.request.headers).toMatchObject({
			clientId: '={{ $credentials.clientId }}',
			clientSecret: '={{ $credentials.clientSecret }}',
		});
	});

	it.each([
		[{ pod: 'eu1' }, 'https://gateway.qg1.apps.qualys.eu'],
		[{ pod: 'custom', baseUrl: 'gateway.example.com' }, 'https://gateway.example.com'],
		[{ pod: 'custom', baseUrl: ' http://gateway.example.com' }, 'https://gateway.example.com'],
	])('should test against the HTTPS gateway for %o', (credentials, expected) => {
		const expression = String(credential.test.request.baseURL);
		const body = expression.replace(/^=\{\{/, '').replace(/\}\}$/, '');
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const evaluate = new Function('$credentials', `return (${body});`) as (
			value: Record<string, string>,
		) => string;

		expect(evaluate(credentials)).toBe(expected);
	});

	it('should send the client secret only as a password field', () => {
		const secret = credential.properties.find((property) => property.name === 'clientSecret');

		expect(secret?.typeOptions?.password).toBe(true);
	});
});
