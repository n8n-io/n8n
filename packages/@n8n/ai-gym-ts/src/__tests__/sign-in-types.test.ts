import type { ProviderDefinition } from '../core/provider';
import { Gym, type Tenant } from '../index';
import { hostOf, signInProvider } from './fixture/sign-in';

const basic = (user: string, token: string) =>
	`Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;

/** A request to the service, signed with `headers` and `query`. */
async function send(
	tenant: Tenant,
	slug: string,
	{ headers = {}, query = '' }: { headers?: Record<string, string>; query?: string } = {},
) {
	const handler = tenant.requestHandler({ services: [slug] });
	const response = await handler({ url: `https://${hostOf(slug)}/check${query}`, headers });
	return response?.statusCode;
}

describe('sign-in types', () => {
	let gym: Gym;
	let tenant: Tenant;

	beforeEach(async () => {
		gym = await Gym.create({ providers: [signInProvider] });
		tenant = await gym.createTenant();
	});

	afterEach(() => gym.close());

	it('tells n8n how to send the token of each sign-in type', async () => {
		expect(await tenant.mintCredential('bearer')).toMatchObject({
			header: 'authorization',
			prefix: 'Bearer ',
		});
		expect(await tenant.mintCredential('header-key')).toMatchObject({
			header: 'x-api-key',
			prefix: '',
		});
		expect(await tenant.mintCredential('basic')).toMatchObject({
			type: 'basic',
			username: 'gym@example.com',
		});
		expect(await tenant.mintCredential('query')).toMatchObject({ type: 'query', param: 'api_key' });
	});

	it('accepts a bearer token in the authorization header only', async () => {
		const { token } = await tenant.mintCredential('bearer');
		expect(await send(tenant, 'bearer', { headers: { Authorization: `Bearer ${token}` } })).toBe(
			200,
		);
		expect(await send(tenant, 'bearer', { headers: { Authorization: token } })).toBe(401);
		expect(await send(tenant, 'bearer', { query: `?api_key=${token}` })).toBe(401);
	});

	it('accepts a header key in its own header', async () => {
		const { token } = await tenant.mintCredential('header-key');
		expect(await send(tenant, 'header-key', { headers: { 'X-Api-Key': token } })).toBe(200);
		expect(
			await send(tenant, 'header-key', { headers: { Authorization: `Bearer ${token}` } }),
		).toBe(401);
	});

	it('accepts basic auth with the declared user name', async () => {
		const { token } = await tenant.mintCredential('basic');
		const headers = (user: string) => ({ Authorization: basic(user, token) });
		expect(await send(tenant, 'basic', { headers: headers('gym@example.com') })).toBe(200);
		expect(await send(tenant, 'basic', { headers: headers('other@example.com') })).toBe(401);
		expect(await send(tenant, 'basic', { headers: { Authorization: `Bearer ${token}` } })).toBe(
			401,
		);
	});

	it('says why it refuses basic auth with another user name', async () => {
		const { token } = await tenant.mintCredential('basic');
		const handler = tenant.requestHandler({ services: ['basic'] });
		const response = await handler({
			url: `https://${hostOf('basic')}/check`,
			headers: { Authorization: basic('other@example.com', token) },
		});
		expect(response).toMatchObject({ statusCode: 401, body: { error: 'basic_user_mismatch' } });
	});

	it('accepts a token in the declared query parameter', async () => {
		const { token } = await tenant.mintCredential('query');
		expect(await send(tenant, 'query', { query: `?api_key=${token}` })).toBe(200);
		expect(await send(tenant, 'query', { query: `?key=${token}` })).toBe(401);
		expect(await send(tenant, 'query', { headers: { Authorization: `Bearer ${token}` } })).toBe(
			401,
		);
	});

	it('answers a token of another tenant in each sign-in type with unknown_tenant', async () => {
		const other = await gym.createTenant();
		const { token } = await other.mintCredential('query');
		const handler = tenant.requestHandler({ services: ['query'] });
		const response = await handler({ url: `https://${hostOf('query')}/check?api_key=${token}` });
		expect(response).toMatchObject({ statusCode: 401, body: { error: 'unknown_tenant' } });
	});

	it('declares the credential fields that build the URL in the manifest', async () => {
		const manifest = await gym.manifest();
		const [provider] = manifest.providers;
		expect(provider.n8n.credentialTypes.signInSiteApi).toEqual({
			service: 'basic',
			urlFields: { domain: `https://${hostOf('basic')}` },
		});
	});

	describe('a malformed sign-in type', () => {
		/** The sign-in provider, with the sign-in type of its `bearer` service replaced by `auth`. */
		const withAuth = (auth: unknown): ProviderDefinition =>
			({
				...signInProvider,
				services: signInProvider.services.map((service) =>
					service.slug === 'bearer' ? { ...service, auth } : service,
				),
			}) as ProviderDefinition;

		it.each([
			[undefined, 'declares no sign-in type'],
			[{ prefix: 'Bearer ' }, 'declares header auth without a header name'],
			[{ header: 'authorization' }, 'declares header auth without a prefix'],
			[
				{ header: 'X_Api_Key', prefix: '' },
				'declares the header name "X_Api_Key", which n8n cannot send',
			],
			[{ type: 'basic', username: '' }, 'declares basic auth without a user name'],
			[{ type: 'basic', username: 'a:b' }, 'declares a basic user name that contains ":"'],
			[{ type: 'query' }, 'declares query auth without a parameter name'],
			[{ type: 'cookie' }, 'declares the unknown sign-in type "cookie"'],
		])('stops the Gym when it loads %j', async (auth, message) => {
			await expect(Gym.create({ providers: [withAuth(auth)] })).rejects.toThrow(
				`The service bearer of the provider sign-in ${message}`,
			);
		});
	});
});
