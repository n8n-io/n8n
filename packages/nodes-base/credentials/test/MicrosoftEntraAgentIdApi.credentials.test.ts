import { OutboundHttp } from '@n8n/backend-network';
import { SecurityConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { ICredentialDataDecryptedObject, IHttpRequestHelper } from 'n8n-workflow';

import { MicrosoftEntraAgentIdApi } from '../MicrosoftEntraAgentIdApi.credentials';

const TEST_PRIVATE_KEY =
	'-----BEGIN PRIVATE KEY-----MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQDOTbaad5QVCuNX/6JIIMN7mwi3I7w6PIoZJ9PalrFls+hg/93cPuqqjFtpBFt3QJONATdY1CHWHExAYv5QkXaf70Yf1B8zkuWgkcAuYBaRQAlSM0v3VRzBZwaJ6VcGB8Q6qlukavAy7PauAHAXgsbWfwQiTftP2JXiqW5rq0UQug9P8ehpyL5S4VCPgglFe1XpWAfSuPV5QJpDCN/tnERaL5f1XwN55l6lJ/sAN/S4oiRczgZ1gHX1Iu8yj2llpgVbZgZnBpqKWbqyQ1XA4EUsnwDnuO/EbApyzx3RLVB/PLd2BZHfG7F4GIy7X3DiL03v/RQ0Lkwz30nsBy9j2GsXAgMBAAECggEAfbIHwdF9ndyGa8VLINslf5gUFVFmi6z7DxyfDZ2m9CpLOV5r1JdY7xSZVUDcYaosvEqzaCHHg+a15rzp6jjWp9dnSFk7sXadBdoH17mfxlvX0geDD20CGiwlZb2P0hLFUmEdeO3W75BFM/r8ULbTYzj8UdJlfl6d4/4LUvqFGAzL8vmjEAn6oxPgWjvX38qSf0PXX+mckSy4Xs/S2nhO4TSfedluGHPZblzS8P8b+YggzsI1LBhvayxdsidDEUgszmqhmFkL3ItNUZ7An4kaJUoaXsT8O0PCVO5SGpdfOsjw5cYMKzUJhzR9Kvz1MKL+4yRwuomcFDUlD6vQYS5E0QKBgQD5UBgR9UiMO/NGqFi29z2tKTCsZ9O9A94IStcrRFr2nzvMLG+We7GaDYtKKcp1bdWnmVN7R6OGkm2A3JK9dKfGZ2eZIMLP3wm4xWzklnPHBeJtNBoQUy6m6ZRuVUGON78MDYJ1yV2O2yKExEipOYrABGOwrrEYRipvqD7QmTRt+wKBgQDT1kvKXZfcjp+/nzNcXFsCBX7NUiRKgerJL5lDCiWV78IhXyTybI5vndeWtOWPccCwRAEaUGjBDDxN/o62HnDToCA6CuSO3jKETDx0sKaectLJoJIR0fJav43BZCN/yz2IpFx5337+KEohj+fwO0dtlMuqlwcrGFVN8Y9CQVi4lQKBgDELDHEb6zWK5YRUwX7cjAlwPN7tXb2k8Rx4fHNKcwposH6tjxXvJzTCzU+9gNIw1QKvKrjpksV6MIhU25jhRc/Fr59zzl7N5T+vtogRAJ16Dtykjyv+8QJsmIJLyyWK2c4pKiy5e+oKOXQcmJ6RbzXupx2uf6/ivZ5RXmnyeVnZAoGAfuAWvLmZvwvdOhPL20GlcGyCKc9M1SNC0ASmMrTdFhRnnT0zD89c8BUFjsoBxAxJcEkKsAwA8b62T7BrIUDSKq35H0pu4fLLJtnSS8GRyczT2tdFJU8tbJTV/kJP0LaVwEVQ7d2iXe8bl0ZtkECw4zz/TsjuDi2gyfIn73LcBJECgYAoWcd2MNH7NdIyYeHkePcmxKVUvMstkuSDjbabEKbLEvtnjN1HG3sZ2M+owODYAVcEzZr20w9nsRsPSEa5Lqra2Ymq0oDvZkEuBJv8M6QMOKzY0o8yuWgm/S9fY6+toQA8QNaC/8Ojl0CL/TVMAE6Ri/DpCyvr54Gsm8fiRDSsww==-----END PRIVATE KEY-----';

const TEST_CERTIFICATE =
	'-----BEGIN CERTIFICATE-----MIICqDCCAZACCQCCBsk1456fOjANBgkqhkiG9w0BAQsFADAWMRQwEgYDVQQDDAtlbnQxMDAtdGVzdDAeFw0yNjA2MjQxMjM2NDZaFw0zNjA2MjExMjM2NDZaMBYxFDASBgNVBAMMC2VudDEwMC10ZXN0MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAzk22mneUFQrjV/+iSCDDe5sItyO8OjyKGSfT2paxZbPoYP/d3D7qqoxbaQRbd0CTjQE3WNQh1hxMQGL+UJF2n+9GH9QfM5LloJHALmAWkUAJUjNL91UcwWcGielXBgfEOqpbpGrwMuz2rgBwF4LG1n8EIk37T9iV4qlua6tFELoPT/Hoaci+UuFQj4IJRXtV6VgH0rj1eUCaQwjf7ZxEWi+X9V8DeeZepSf7ADf0uKIkXM4GdYB19SLvMo9pZaYFW2YGZwaailm6skNVwOBFLJ8A57jvxGwKcs8d0S1Qfzy3dgWR3xuxeBiMu19w4i9N7/0UNC5MM99J7AcvY9hrFwIDAQABMA0GCSqGSIb3DQEBCwUAA4IBAQC/Ke/e7fK0OT7/JBMfwj81stZ5kRJ3S/nvdtlnA+htRSWt17crZRIta6gYUuEFl+sQquKDzXHL70eO4FzfHxAJ5HKgANvb1RIm5NeWxOHCvwIbbNRDbjlPJ6TulO2L29DK7N8U43EhbVLuJ16OQQsf5kN2OGBRCxBz4rzVywvus+TSLfmYHHGbgdyFkuNH6J7V+VrbefNPy/4BiTo2nj7hcdtdVNnrydJhniqUcrWJN4aiiyFQ6G4tum+EgcDAAdmSdY6EJhUYK6WAVoCHq5O97sYdSk0HeOwALnESSaVVksnGz/57h7cn+DK8zrrDbUCeq0L0Rc5i5mToAdSF4NQG-----END CERTIFICATE-----';

const TOKEN_URL = 'https://login.microsoftonline.com/tenant-id/oauth2/v2.0/token';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const EXCHANGE_SCOPE = 'api://AzureADTokenExchange/.default';
const AGENT_USER_ID = '1175d3b3-5f34-4a45-9a82-ecd5c7f7605f';

describe('MicrosoftEntraAgentIdApi Credential', () => {
	const credential = new MicrosoftEntraAgentIdApi();
	const helpers = { helpers: {} } as unknown as IHttpRequestHelper;
	const requestMock = vi.fn();

	const autonomous = {
		authentication: 'clientSecret',
		tenantId: 'tenant-id',
		clientId: 'blueprint-id',
		clientSecret: 'blueprint-secret',
		agentIdentityId: 'agent-id',
		flow: 'autonomous',
		scope: 'https://graph.microsoft.com/.default',
	};

	const preAuthentication = async (credentials: ICredentialDataDecryptedObject) =>
		await credential.preAuthentication.call(helpers, credentials);

	/** The form fields of the nth token request. */
	const sentFields = (n: number) =>
		Object.fromEntries(new URLSearchParams(requestMock.mock.calls[n][0].body as string));

	beforeEach(() => {
		requestMock.mockReset();
		vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
			if (token === OutboundHttp) return { requests: () => ({ request: requestMock }) };
			throw new Error('unexpected DI token');
		});
	});

	it('gets the agent identity token with the blueprint token as its client assertion', async () => {
		requestMock
			.mockResolvedValueOnce({ access_token: 'blueprint-token' })
			.mockResolvedValueOnce({ access_token: 'agent-token' });

		const result = await preAuthentication(autonomous);

		expect(result).toEqual({ accessToken: 'agent-token' });
		expect(requestMock).toHaveBeenCalledTimes(2);
		expect(requestMock.mock.calls.map(([options]) => options.url)).toEqual([TOKEN_URL, TOKEN_URL]);
		expect(sentFields(0)).toEqual({
			grant_type: 'client_credentials',
			client_id: 'blueprint-id',
			scope: EXCHANGE_SCOPE,
			fmi_path: 'agent-id',
			client_secret: 'blueprint-secret',
		});
		expect(sentFields(1)).toEqual({
			grant_type: 'client_credentials',
			scope: 'https://graph.microsoft.com/.default',
			client_id: 'agent-id',
			client_assertion_type: ASSERTION_TYPE,
			client_assertion: 'blueprint-token',
		});
	});

	it.each([
		['an object ID as user_id', AGENT_USER_ID, { user_id: AGENT_USER_ID }],
		['a user principal name as username', 'agent@contoso.com', { username: 'agent@contoso.com' }],
	])(
		'gets the agent user token in three requests, with %s',
		async (_label, agentUser, userField) => {
			requestMock
				.mockResolvedValueOnce({ access_token: 'blueprint-token' })
				.mockResolvedValueOnce({ access_token: 'agent-identity-token' })
				.mockResolvedValueOnce({ access_token: 'agent-user-token' });

			const result = await preAuthentication({
				...autonomous,
				flow: 'agentUser',
				agentUser,
				scope: 'https://graph.microsoft.com/User.Read',
			});

			expect(result).toEqual({ accessToken: 'agent-user-token' });
			expect(requestMock).toHaveBeenCalledTimes(3);
			expect(sentFields(0)).toMatchObject({ client_id: 'blueprint-id', fmi_path: 'agent-id' });
			expect(sentFields(1)).toEqual({
				grant_type: 'client_credentials',
				scope: EXCHANGE_SCOPE,
				client_id: 'agent-id',
				client_assertion_type: ASSERTION_TYPE,
				client_assertion: 'blueprint-token',
			});
			// No `requested_token_use`: Microsoft's own library does not send it on this request.
			expect(sentFields(2)).toEqual({
				grant_type: 'user_fic',
				scope: 'https://graph.microsoft.com/User.Read',
				client_id: 'agent-id',
				client_assertion_type: ASSERTION_TYPE,
				client_assertion: 'blueprint-token',
				...userField,
				user_federated_identity_credential: 'agent-identity-token',
			});
		},
	);

	it('signs only the blueprint request with the certificate', async () => {
		requestMock
			.mockResolvedValueOnce({ access_token: 'blueprint-token' })
			.mockResolvedValueOnce({ access_token: 'agent-token' });

		await preAuthentication({
			...autonomous,
			authentication: 'certificate',
			clientSecret: '',
			privateKey: TEST_PRIVATE_KEY,
			certificate: TEST_CERTIFICATE,
		});

		const blueprintRequest = sentFields(0);
		expect(blueprintRequest.client_secret).toBeUndefined();
		expect(blueprintRequest.client_assertion_type).toBe(ASSERTION_TYPE);
		const [, payload] = blueprintRequest.client_assertion.split('.');
		expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toMatchObject({
			iss: 'blueprint-id',
			sub: 'blueprint-id',
			aud: TOKEN_URL,
		});
		expect(sentFields(1).client_assertion).toBe('blueprint-token');
	});

	it('names the refused token request and the AADSTS number, and stops', async () => {
		requestMock.mockResolvedValueOnce({ access_token: 'blueprint-token' }).mockResolvedValueOnce({
			error: 'invalid_client',
			error_codes: [7002134],
			error_description: 'AADSTS7002134: text with IDs that must not reach the user',
		});

		await expect(
			preAuthentication({ ...autonomous, flow: 'agentUser', agentUser: AGENT_USER_ID }),
		).rejects.toThrow('Microsoft Entra did not return the agent identity token (AADSTS7002134)');
		expect(requestMock).toHaveBeenCalledTimes(2);
		// The body of a refusal is readable only when the HTTP client does not reject on the status.
		expect(requestMock.mock.calls[1][0].ignoreHttpStatusErrors).toBe(true);
	});

	it.each([
		['the agent identity ID', { agentIdentityId: '' }],
		['the agent user in the agent user flow', { flow: 'agentUser', agentUser: ' ' }],
		['the client secret', { clientSecret: '' }],
	])('sends no request without %s', async (_label, override) => {
		await expect(preAuthentication({ ...autonomous, ...override })).rejects.toThrow(
			'Microsoft Entra Agent ID credentials are incomplete',
		);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it('attaches the cached token as a bearer header', async () => {
		const options = await credential.authenticate(
			{ ...autonomous, accessToken: 'cached' },
			{ url: 'https://graph.microsoft.com/v1.0/users', headers: { Accept: 'application/json' } },
		);

		expect(options.headers).toEqual({ Accept: 'application/json', Authorization: 'Bearer cached' });
		expect(requestMock).not.toHaveBeenCalled();
	});

	it('marks the cached token as a password, so the API does not return it', () => {
		const cachedToken = credential.properties.find(({ name }) => name === 'accessToken');

		expect(cachedToken?.typeOptions).toEqual({ expirable: true, password: true });
	});

	it.each(['authentication', 'flow'])(
		'does not accept an expression for the selector %s',
		(name) => {
			expect(
				credential.properties.find((property) => property.name === name)?.noDataExpression,
			).toBe(true);
		},
	);

	describe('managed identity as the blueprint authentication', () => {
		const IDENTITY_ENDPOINT = 'http://localhost:42356/msi/token';
		const MANAGED_IDENTITY_CLIENT_ID = '0a1b2c3d-1111-2222-3333-444455556666';
		const managedIdentity = {
			authentication: 'managedIdentity',
			tenantId: 'tenant-id',
			clientId: 'blueprint-id',
			agentIdentityId: 'agent-id',
			flow: 'autonomous',
			scope: 'https://graph.microsoft.com/.default',
		};

		const withAccess = (enabled: boolean) => {
			vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
				if (token === OutboundHttp) return { requests: () => ({ request: requestMock }) };
				if (token === SecurityConfig) return { azureManagedIdentityAccess: enabled };
				throw new Error('unexpected DI token');
			});
		};

		beforeEach(() => {
			vi.stubEnv('IDENTITY_ENDPOINT', IDENTITY_ENDPOINT);
			vi.stubEnv('IDENTITY_HEADER', 'identity-header-value');
			withAccess(true);
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it('sends the token of the managed identity as the client assertion of the blueprint, and no secret', async () => {
			requestMock
				.mockResolvedValueOnce({ access_token: 'managed-identity-token' })
				.mockResolvedValueOnce({ access_token: 'blueprint-token' })
				.mockResolvedValueOnce({ access_token: 'agent-token' });

			const result = await preAuthentication(managedIdentity);

			expect(result).toEqual({ accessToken: 'agent-token' });
			expect(requestMock).toHaveBeenCalledTimes(3);
			const identityRequest = requestMock.mock.calls[0][0];
			expect(identityRequest).toMatchObject({
				url: `${IDENTITY_ENDPOINT}?resource=api%3A%2F%2FAzureADTokenExchange&api-version=2019-08-01`,
				method: 'GET',
				headers: { 'X-IDENTITY-HEADER': 'identity-header-value' },
			});
			expect(sentFields(1)).toEqual({
				grant_type: 'client_credentials',
				client_id: 'blueprint-id',
				scope: EXCHANGE_SCOPE,
				fmi_path: 'agent-id',
				client_assertion_type: ASSERTION_TYPE,
				client_assertion: 'managed-identity-token',
			});
			expect(sentFields(2)).toMatchObject({
				client_id: 'agent-id',
				client_assertion: 'blueprint-token',
			});
		});

		it('selects a user-assigned identity by its client ID', async () => {
			requestMock
				.mockResolvedValueOnce({ access_token: 'managed-identity-token' })
				.mockResolvedValueOnce({ access_token: 'blueprint-token' })
				.mockResolvedValueOnce({ access_token: 'agent-token' });

			await preAuthentication({
				...managedIdentity,
				managedIdentityClientId: MANAGED_IDENTITY_CLIENT_ID,
			});

			const url = new URL(requestMock.mock.calls[0][0].url as string);
			expect(url.searchParams.get('client_id')).toBe(MANAGED_IDENTITY_CLIENT_ID);
		});

		it('sends no request when the instance does not allow the managed identity', async () => {
			withAccess(false);

			await expect(preAuthentication(managedIdentity)).rejects.toThrow(
				'Access to the Azure managed identity of this n8n instance is disabled',
			);
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('sends no request when the host has no managed identity', async () => {
			vi.stubEnv('IDENTITY_ENDPOINT', '');

			await expect(preAuthentication(managedIdentity)).rejects.toThrow(
				'The host of this n8n instance has no Azure managed identity',
			);
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('sends no request for a client ID that is not a GUID', async () => {
			await expect(
				preAuthentication({ ...managedIdentity, managedIdentityClientId: 'x&resource=other' }),
			).rejects.toThrow('The client ID of the managed identity is not a valid GUID');
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('stops when the managed identity gives no token, and does not show the answer', async () => {
			requestMock.mockResolvedValueOnce({ error: 'details of the host' });

			await expect(preAuthentication(managedIdentity)).rejects.toThrow(
				/^The Azure managed identity did not return a token$/,
			);
			expect(requestMock).toHaveBeenCalledTimes(1);
		});

		it('does not read the managed identity for a credential that uses a client secret', async () => {
			withAccess(false);
			requestMock
				.mockResolvedValueOnce({ access_token: 'blueprint-token' })
				.mockResolvedValueOnce({ access_token: 'agent-token' });

			await preAuthentication(autonomous);

			expect(requestMock.mock.calls.map(([options]) => options.url)).toEqual([
				TOKEN_URL,
				TOKEN_URL,
			]);
		});
	});

	describe('on-behalf-of flow', () => {
		const onBehalfOf = {
			...autonomous,
			flow: 'onBehalfOf',
			userToken: 'Bearer user-token',
			scope: 'https://graph.microsoft.com/User.Read',
		};

		it('exchanges the user token on each request and ignores a cached token', async () => {
			requestMock
				.mockResolvedValueOnce({ access_token: 'blueprint-token' })
				.mockResolvedValueOnce({ access_token: 'token-for-user' });

			const options = await credential.authenticate(
				{ ...onBehalfOf, accessToken: 'cached' },
				{ url: 'https://graph.microsoft.com/v1.0/me' },
			);

			expect(options.headers).toEqual({ Authorization: 'Bearer token-for-user' });
			expect(requestMock).toHaveBeenCalledTimes(2);
			expect(sentFields(0)).toMatchObject({ client_id: 'blueprint-id', fmi_path: 'agent-id' });
			// The `Bearer` prefix of a header value is not part of the assertion.
			expect(sentFields(1)).toEqual({
				grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
				scope: 'https://graph.microsoft.com/User.Read',
				client_id: 'agent-id',
				client_assertion_type: ASSERTION_TYPE,
				client_assertion: 'blueprint-token',
				assertion: 'user-token',
				requested_token_use: 'on_behalf_of',
			});

			// A second request gets a new exchange, not the token of the first request.
			requestMock
				.mockResolvedValueOnce({ access_token: 'blueprint-token-2' })
				.mockResolvedValueOnce({ access_token: 'token-for-user-2' });

			const secondOptions = await credential.authenticate(
				{ ...onBehalfOf, accessToken: 'cached' },
				{ url: 'https://graph.microsoft.com/v1.0/me' },
			);

			expect(secondOptions.headers).toEqual({ Authorization: 'Bearer token-for-user-2' });
			expect(requestMock).toHaveBeenCalledTimes(4);
			expect(sentFields(3)).toMatchObject({
				client_assertion: 'blueprint-token-2',
				assertion: 'user-token',
				requested_token_use: 'on_behalf_of',
			});
		});

		it('gives the stored credential no token to keep', async () => {
			await expect(preAuthentication(onBehalfOf)).resolves.toEqual({});
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('sends no request without the user token', async () => {
			await expect(
				credential.authenticate({ ...onBehalfOf, userToken: '' }, { url: 'https://example.com' }),
			).rejects.toThrow('Microsoft Entra Agent ID credentials are incomplete');
			expect(requestMock).not.toHaveBeenCalled();
		});
	});
});
