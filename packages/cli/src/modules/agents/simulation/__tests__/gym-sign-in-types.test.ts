import { Gym, type ProviderAuth, type ProviderDefinition } from '@n8n/ai-gym-ts';
import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { InProcessGymTenantAdapter } from '../gym/in-process-gym-tenant';

/**
 * A fixture provider with one service for each sign-in type. A service answers 200 with the
 * request it got when the request carries a token of the tenant in the place that its sign-in
 * type names, and 401 when it does not.
 */
const SIGN_IN_TYPES: Record<string, ProviderAuth> = {
	bearer: { header: 'authorization', prefix: 'Bearer ' },
	'header-key': { header: 'x-api-key', prefix: '' },
	basic: { type: 'basic', username: 'gym@example.com' },
	query: { type: 'query', param: 'api_key' },
};

const hostOf = (slug: string) => `${slug}.sign-in.test`;

const signInProvider: ProviderDefinition = {
	id: 'sign-in',
	title: 'Sign-in types',
	version: 1,
	services: Object.entries(SIGN_IN_TYPES).map(([slug, auth]) => ({
		slug,
		hosts: [hostOf(slug)],
		auth,
	})),
	storeNamespaces: ['sign-in'],
	n8n: { nodeTypes: {}, credentialTypes: {} },
	load: async () =>
		Object.fromEntries(
			Object.keys(SIGN_IN_TYPES).map((slug) => [
				slug,
				{
					slug,
					hosts: [hostOf(slug)],
					tokenPrefix: 'si-',
					mintCredential: (_context, token) => ({ service: slug, token }),
					handle: (context, request) => {
						const ok = context.ownsRequest(slug, request);
						return {
							response: {
								statusCode: ok ? 200 : 401,
								headers: {},
								body: { headers: request.headers, query: Object.fromEntries(request.query) },
							},
							eventType: 'sign_in.checked',
							ok,
						};
					},
					replyWithoutTenant: () => ({ statusCode: 401, headers: {}, body: {} }),
					stateView: () => ({}),
				},
			]),
		),
};

describe('sign-in types of the AI Gym', () => {
	let gym: Gym;
	let adapter: InProcessGymTenantAdapter;

	beforeEach(async () => {
		gym = await Gym.create({ providers: [signInProvider] });
		adapter = new InProcessGymTenantAdapter(await gym.createTenant(), () => false, mock<Logger>());
	});

	afterEach(async () => {
		await adapter.close();
		gym.close();
	});

	const send = async (slug: string, url = `https://${hostOf(slug)}/check`) =>
		await adapter.handle(slug, { method: 'GET', url, headers: { accept: 'application/json' } });

	it.each(Object.keys(SIGN_IN_TYPES))(
		'signs a %s request so that the provider accepts it',
		async (slug) => {
			await expect(send(slug)).resolves.toMatchObject({ statusCode: 200 });
		},
	);

	it('sends a bearer token in the authorization header', async () => {
		const response = await send('bearer');

		expect(response?.body).toMatchObject({
			headers: { accept: 'application/json', authorization: expect.stringMatching(/^Bearer si-/) },
		});
	});

	it('sends a header key without a prefix', async () => {
		const response = await send('header-key');

		expect(response?.body).toMatchObject({
			headers: { 'x-api-key': expect.stringMatching(/^si-/) },
		});
		expect(response?.body).not.toMatchObject({ headers: { authorization: expect.anything() } });
	});

	it('sends basic auth with the user name of the provider', async () => {
		const response = await send('basic');
		const { headers } = response?.body as { headers: Record<string, string> };
		const [scheme, encoded] = headers.authorization.split(' ');

		expect(scheme).toBe('Basic');
		expect(Buffer.from(encoded, 'base64').toString('utf8')).toMatch(/^gym@example\.com:si-/);
	});

	it('sends the token in the query parameter and keeps the other parameters', async () => {
		const response = await send('query', `https://${hostOf('query')}/check?page=2&api_key=old`);

		expect(response?.body).toMatchObject({
			query: { page: '2', api_key: expect.stringMatching(/^si-/) },
		});
		expect(response?.body).not.toMatchObject({ headers: { authorization: expect.anything() } });
	});
});
