import { ClientOAuth2 } from '@n8n/client-oauth2';
import { Expression, type IDataObject, type IWorkflowDataProxyData } from 'n8n-workflow';
import nock from 'nock';
import { mock } from 'vitest-mock-extended';

import { FreshdeskOAuth2Api } from '../FreshdeskOAuth2Api.credentials';

describe('FreshdeskOAuth2Api Credential', () => {
	const freshdeskOAuth2Api = new FreshdeskOAuth2Api();
	const getDefault = (name: string) =>
		freshdeskOAuth2Api.properties.find((p) => p.name === name)?.default;
	const defaultScopes = String(getDefault('enabledScopes')).split(' ');

	// Resolves the credential's scope expression against the given field values,
	// then splits it on spaces like the OAuth service does
	const expression = new Expression('UTC');
	const resolveScopes = async (self: IDataObject) =>
		await expression.withIsolate(async () =>
			String(
				expression.resolveSimpleParameterValue(
					String(getDefault('scope')),
					mock<IWorkflowDataProxyData>({ $self: self }),
				),
			).split(' '),
		);
	const getScopesFromUri = (authUri: string) =>
		new URL(authUri).searchParams.get('scope')?.split(' ');

	// The credential builds these URLs from the organization domain the user enters
	const baseUrl = 'https://acme.myfreshworks.com';
	const authorizationUri = `${baseUrl}/org/oauth/v2/authorize`;
	const accessTokenUri = `${baseUrl}/org/oauth/v2/token`;
	const redirectUri = 'http://localhost:5678/rest/oauth2-credential/callback';
	const clientId = 'test-client-id';
	const clientSecret = 'test-client-secret';

	const createOAuthClient = (scopes: string[]) =>
		new ClientOAuth2({
			clientId,
			clientSecret,
			accessTokenUri,
			authorizationUri,
			redirectUri,
			scopes,
		});

	beforeAll(() => {
		nock.disableNetConnect();
	});

	afterAll(() => {
		nock.restore();
	});

	afterEach(() => {
		nock.cleanAll();
	});

	it('should have correct credential metadata', () => {
		expect(freshdeskOAuth2Api.name).toBe('freshdeskOAuth2Api');
		expect(freshdeskOAuth2Api.extends).toEqual(['oAuth2Api']);
		expect(getDefault('grantType')).toBe('authorizationCode');
		expect(getDefault('authUrl')).toBe('=https://{{$self["orgDomain"]}}/org/oauth/v2/authorize');
		expect(getDefault('accessTokenUrl')).toBe('=https://{{$self["orgDomain"]}}/org/oauth/v2/token');
		expect(getDefault('authQueryParameters')).toBe('');
		// Freshworks expects the client credentials in a Basic auth header
		expect(getDefault('authentication')).toBe('header');
	});

	it('asks for the default scopes unless the user turned on custom scopes', () => {
		expect(getDefault('scope')).toBe(
			`={{$self["customScopes"] ? $self["enabledScopes"] : "${defaultScopes.join(' ')}"}}`,
		);
		expect(defaultScopes).toEqual(
			expect.arrayContaining([
				'freshdesk.tickets.create',
				'freshdesk.tickets.view',
				'freshdesk.tickets.view_all',
				'freshdesk.tickets.edit',
				'freshdesk.tickets.delete',
				'freshdesk.contacts.create',
				'freshdesk.contacts.view',
			]),
		);
	});

	it('should include the default scopes in the authorization URI', async () => {
		// Custom scopes are off, so the scopes typed in the hidden field must be ignored
		const scopes = await resolveScopes({
			customScopes: false,
			enabledScopes: 'freshdesk.tickets.view',
		});
		const authUri = createOAuthClient(scopes).code.getUri();

		expect(authUri.startsWith(authorizationUri)).toBe(true);
		expect(authUri).toContain(`client_id=${clientId}`);
		expect(authUri).toContain('response_type=code');
		expect(getScopesFromUri(authUri)).toEqual(defaultScopes);
	});

	it('should send the client credentials in a Basic auth header on token exchange', async () => {
		const code = 'test-auth-code';
		const basicAuth = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
		nock(baseUrl, { reqheaders: { authorization: basicAuth } })
			.post('/org/oauth/v2/token', (body: Record<string, unknown>) => {
				return body.code === code && body.grant_type === 'authorization_code';
			})
			.reply(200, {
				access_token: 'test-access-token',
				refresh_token: 'test-refresh-token',
				token_type: 'Bearer',
				expires_in: 1800,
				scope: defaultScopes.join(' '),
			});

		const token = await createOAuthClient(defaultScopes).code.getToken(
			`${redirectUri}?code=${code}`,
		);

		expect(token.accessToken).toBe('test-access-token');
		expect(token.refreshToken).toBe('test-refresh-token');
	});

	it('should refresh an expired access token', async () => {
		nock(baseUrl)
			.post('/org/oauth/v2/token', (body: Record<string, unknown>) => {
				return body.grant_type === 'refresh_token' && body.refresh_token === 'old-refresh-token';
			})
			.reply(200, {
				access_token: 'new-access-token',
				refresh_token: 'new-refresh-token',
				token_type: 'Bearer',
				expires_in: 1800,
			});

		const oauthClient = createOAuthClient(defaultScopes);
		const expiredToken = oauthClient.createToken({
			access_token: 'old-access-token',
			refresh_token: 'old-refresh-token',
			token_type: 'Bearer',
		});
		const refreshed = await expiredToken.refresh();

		expect(refreshed.accessToken).toBe('new-access-token');
	});

	it('should request only the custom scopes the user set', async () => {
		const customScopes = ['freshdesk.tickets.view', 'freshdesk.tickets.view_all'];
		const scopes = await resolveScopes({
			customScopes: true,
			enabledScopes: customScopes.join(' '),
		});
		const authUri = createOAuthClient(scopes).code.getUri();

		expect(getScopesFromUri(authUri)).toEqual(customScopes);
	});
});
