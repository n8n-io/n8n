import type { Logger } from '@n8n/backend-common';
import { LOWEST_SHUTDOWN_PRIORITY, ShutdownMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { PackagedAiGym, tenantLabel } from '../gym/packaged-ai-gym';

const sdk = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@n8n/ai-gym', () => ({ Gym: { create: sdk.create } }));

const manifest = { vendors: [{ slug: 'slack', hosts: ['slack.com'] }] };

/** A fake of the package, with a mint that the test settles. */
function fakeSdk() {
	const dispatch = vi.fn(async () => ({ statusCode: 200, headers: {}, body: { ok: true } }));
	let mint: (credential: { token: string }) => void = () => {};
	const minted = new Promise<{ token: string }>((resolve) => {
		mint = resolve;
	});
	const tenant = {
		id: 'tenant-1',
		mintCredential: vi.fn(async () => await minted),
		requestHandler: vi.fn(() => dispatch),
		destroy: vi.fn(async () => ({ deleted: true })),
	};
	const gym = {
		manifest: vi.fn(async () => manifest),
		createTenant: vi.fn(async () => tenant),
		close: vi.fn(),
	};
	sdk.create.mockResolvedValue(gym);
	return { gym, tenant, dispatch, mint: () => mint({ token: 'minted-token' }) };
}

function packagedGym() {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	return new PackagedAiGym(logger);
}

const request = { method: 'POST', url: 'https://slack.com/api/chat.postMessage', body: {} };

describe('PackagedAiGym', () => {
	it('starts the Gym with no way to send a request out of n8n', async () => {
		fakeSdk();

		await packagedGym().ready();

		const [options] = sdk.create.mock.calls[0] as [
			{ autoDeliverWebhooks: boolean; outboundFetch: typeof fetch },
		];
		expect(options.autoDeliverWebhooks).toBe(false);
		await expect(options.outboundFetch('http://example.invalid/hook')).rejects.toThrow(
			'The AI Gym does not send requests out of n8n.',
		);
	});

	describe('when the Gym starts but cannot give its manifest', () => {
		it('closes the Gym and reports that it did not load', async () => {
			const { gym } = fakeSdk();
			gym.manifest.mockRejectedValue(new Error('manifest failed'));

			await expect(packagedGym().ready()).rejects.toThrow(
				'The AI Gym did not load on this instance.',
			);

			expect(gym.close).toHaveBeenCalledTimes(1);
		});

		it('reports that it did not load when the close fails too', async () => {
			const { gym } = fakeSdk();
			gym.manifest.mockRejectedValue(new Error('manifest failed'));
			gym.close.mockImplementation(() => {
				throw new Error('close failed');
			});

			await expect(packagedGym().ready()).rejects.toThrow(
				'The AI Gym did not load on this instance.',
			);
		});
	});

	describe('when n8n shuts down', () => {
		it('closes the Gym after the test chats closed their tenants', async () => {
			const { gym } = fakeSdk();
			const packaged = packagedGym();
			await packaged.ready();

			await packaged.shutdown();

			expect(gym.close).toHaveBeenCalledTimes(1);
			// The test chats close their tenants at the default priority, which runs first.
			const last =
				Container.get(ShutdownMetadata).getHandlersByPriority()[LOWEST_SHUTDOWN_PRIORITY];
			expect(last).toContainEqual({ serviceClass: PackagedAiGym, methodName: 'shutdown' });
		});

		it('does not load a Gym that no test chat used', async () => {
			fakeSdk();
			sdk.create.mockClear();

			await packagedGym().shutdown();

			expect(sdk.create).not.toHaveBeenCalled();
		});

		it('does not fail for a Gym that did not load', async () => {
			sdk.create.mockRejectedValue(new Error('Unable to locate aigym.node'));
			const packaged = packagedGym();
			await expect(packaged.ready()).rejects.toThrow();

			await expect(packaged.shutdown()).resolves.toBeUndefined();
		});
	});

	describe('a host that more than one vendor has', () => {
		const vendors = [
			{ slug: 'confluence', hosts: ['api.atlassian.com', '*.atlassian.net'] },
			{ slug: 'jira', hosts: ['api.atlassian.com', '*.atlassian.net'] },
			{ slug: 'facebook', hosts: ['graph.facebook.com'] },
			{ slug: 'whatsapp', hosts: ['graph.facebook.com'] },
			{ slug: 'gmail', hosts: ['www.googleapis.com'] },
			{ slug: 'google', hosts: ['www.googleapis.com'] },
			{ slug: 'slack', hosts: ['slack.com'] },
		];

		async function vendorFor(host: string, nodeType?: string) {
			const { gym } = fakeSdk();
			gym.manifest.mockResolvedValue({ vendors });
			return await packagedGym().vendorForHost(host, nodeType);
		}

		it.each([
			['api.atlassian.com', 'n8n-nodes-base.jira', 'jira'],
			['acme.atlassian.net', 'n8n-nodes-base.jiraTool', 'jira'],
			['graph.facebook.com', 'n8n-nodes-base.whatsApp', 'whatsapp'],
			['graph.facebook.com', 'n8n-nodes-base.facebookGraphApi', 'facebook'],
		])('serves %s for %s from the world of the node: %s', async (host, nodeType, vendor) => {
			await expect(vendorFor(host, nodeType)).resolves.toBe(vendor);
		});

		it.each([
			['api.atlassian.com', 'n8n-nodes-base.httpRequest'],
			['acme.atlassian.net', 'n8n-nodes-base.trello'],
			['acme.atlassian.net', 'n8n-nodes-base.slack'],
			['graph.facebook.com', undefined],
		])('does not simulate %s for %s, which has no world on the host', async (host, nodeType) => {
			await expect(vendorFor(host, nodeType)).resolves.toBeUndefined();
		});

		it('serves a Google host from the Google world, whose token is valid for each API', async () => {
			await expect(vendorFor('www.googleapis.com', 'n8n-nodes-base.gmail')).resolves.toBe('google');
			await expect(vendorFor('www.googleapis.com')).resolves.toBe('google');
		});

		it('serves a host that one vendor has for each node', async () => {
			await expect(vendorFor('slack.com', 'n8n-nodes-base.httpRequest')).resolves.toBe('slack');
			await expect(vendorFor('slack.com')).resolves.toBe('slack');
		});
	});

	describe('the service routes of the Gym', () => {
		const host = 'https://slack.com';

		it.each([
			// As the Gym has them.
			'/_sim/v1/manifest',
			'/_gym/v1/resources',
			'/mcp',
			'/readyz',
			// Percent-encoded, one time and more than one time.
			'/%5Fsim/v1/manifest',
			'/%5fgym/v1/resources',
			'/%6Dcp',
			'/r%65adyz',
			'/_s%69m/v1/manifest',
			'/_gym%2Fv1/resources',
			'/%255Fsim/v1/manifest',
			'/%25255Fgym/v1/resources',
			'/%2525252525255Fsim/v1/manifest',
			// A different case.
			'/_SIM/v1/manifest',
			'/_Gym/v1/resources',
			'/MCP',
			'/ReadyZ',
			// Repeated slashes and back slashes.
			'//_sim/v1/manifest',
			'///mcp',
			'/\\_sim/v1/manifest',
			'\\readyz',
			'/%2F_gym/v1/resources',
			'/%5Cmcp',
			// Dot segments.
			'/x/../_sim/v1/manifest',
			'/./readyz',
			'/api/../../mcp',
			'/x/%2e%2e/_gym/v1/resources',
			'/api/..%2f_sim/v1/manifest',
			// Path parameters, a query, a fragment and a trailing slash.
			'/mcp;x=1',
			'/_sim;v=1/v1/manifest',
			'/_sim/v1/manifest?x=1',
			'/mcp?x=1',
			'/readyz?x=1',
			'/_gym?x=1',
			'/readyz#f',
			'/mcp%3Fx=1',
			'/mcp/',
			'/readyz/',
			// White space and control characters, which a URL parser removes.
			'/\t_sim/v1/manifest',
			'/%09mcp',
			'/%00readyz',
			'/_s\nim/v1/manifest',
			'/%20mcp',
		])('does not send %j to the Gym', async (path) => {
			const { dispatch, tenant: sdkTenant } = fakeSdk();
			const tenant = await packagedGym().openTenant('tenant-1');

			await expect(
				tenant.handle('slack', { method: 'POST', url: `${host}${path}` }),
			).resolves.toBeUndefined();

			expect(dispatch).not.toHaveBeenCalled();
			expect(sdkTenant.mintCredential).not.toHaveBeenCalled();
		});

		it.each([
			'https://user@slack.com/_sim/v1/manifest',
			'https://slack.com:443/mcp',
			'HTTPS://SLACK.COM/readyz',
			'http://slack.com/_gym/v1/resources',
			'https://hooks.slack.com/_sim/v1/manifest',
		])('does not send %j to the Gym', async (url) => {
			const { dispatch } = fakeSdk();
			const tenant = await packagedGym().openTenant('tenant-1');

			await expect(tenant.handle('slack', { method: 'GET', url })).resolves.toBeUndefined();

			expect(dispatch).not.toHaveBeenCalled();
		});

		it.each(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
			'does not send a %s request for a service route to the Gym',
			async (method) => {
				const { dispatch } = fakeSdk();
				const tenant = await packagedGym().openTenant('tenant-1');

				await expect(
					tenant.handle('slack', { method, url: `${host}/mcp` }),
				).resolves.toBeUndefined();

				expect(dispatch).not.toHaveBeenCalled();
			},
		);

		it.each([
			`${host}/%zz_sim/v1/manifest`,
			`${host}/_sim%/v1/manifest`,
			`${host}/api/%`,
			`${host}/api/chat.postMessage%2`,
			`${host}/%E0%A4%A`,
			'not a url',
			'https://',
			'/_sim/v1/manifest',
		])('does not send %j, which does not decode or parse, to the Gym', async (url) => {
			const { dispatch } = fakeSdk();
			const tenant = await packagedGym().openTenant('tenant-1');

			await expect(tenant.handle('slack', { method: 'GET', url })).resolves.toBeUndefined();

			expect(dispatch).not.toHaveBeenCalled();
		});

		it.each([
			'/api/chat.postMessage',
			'/api/conversations.history?channel=C01GENERAL1&limit=10',
			// A service route name that is not the first segment.
			'/api/mcp',
			'/api/readyz',
			'/api/_sim/v1/manifest',
			'/v1/_gym',
			'/x/mcp/../y',
			// A service route name that is a part of a longer first segment.
			'/mcpx',
			'/mcp-servers/list',
			'/readyzz',
			'/_simulate',
			'/_gymnasium',
			'/x_sim',
			// Routes of a vendor that look like a service route.
			'/_oauth/token',
			'/healthz',
			// Encoded characters that a vendor path can have.
			'/api/files%20list',
			'/api/a%2Fb',
			'/api/caf%C3%A9',
			'/api/100%25',
			// The query and the fragment are not a part of the path.
			'/api/search?q=/mcp',
			'/api/search?next=%2F_sim%2Fv1&rate=100%',
			'/api/page#/readyz',
		])('sends %j to the Gym', async (path) => {
			const { dispatch, mint } = fakeSdk();
			const tenant = await packagedGym().openTenant('tenant-1');
			mint();

			await expect(
				tenant.handle('slack', { method: 'POST', url: `${host}${path}` }),
			).resolves.toEqual({ statusCode: 200, headers: {}, body: { ok: true } });

			expect(dispatch).toHaveBeenCalledTimes(1);
			expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ url: `${host}${path}` }));
		});

		describe('when the Gym replies with a redirect', () => {
			async function replyTo(statusCode: number, headers: Record<string, string>) {
				const { dispatch, mint } = fakeSdk();
				dispatch.mockResolvedValue({ statusCode, headers, body: { ok: false } });
				const tenant = await packagedGym().openTenant('tenant-1');
				mint();
				return await tenant.handle('slack', { method: 'GET', url: `${host}/api/a/b` });
			}

			it.each([
				'/_sim/v1/manifest',
				'/mcp',
				'../../readyz',
				'/%5Fgym/v1/resources',
				'//slack.com/_sim/v1/manifest',
				'https://slack.com/mcp?x=1',
				'https://hooks.slack.com/readyz',
				'/api/%zz',
				'https://',
			])('gives no reply when the redirect goes to %j', async (location) => {
				await expect(replyTo(307, { location })).resolves.toBeUndefined();
				await expect(replyTo(301, { Location: location })).resolves.toBeUndefined();
			});

			it.each(['/api/next', 'https://slack.com/api/mcp', '../c'])(
				'gives the reply when the redirect goes to %j',
				async (location) => {
					await expect(replyTo(302, { location })).resolves.toMatchObject({ statusCode: 302 });
				},
			);

			it('gives a reply that is not a redirect, whatever its headers are', async () => {
				await expect(replyTo(200, { location: '/_sim/v1/manifest' })).resolves.toMatchObject({
					statusCode: 200,
				});
				await expect(replyTo(304, {})).resolves.toMatchObject({ statusCode: 304 });
			});
		});
	});

	describe('the credential that the tenant minted', () => {
		async function signed(vendor: string, credential: object, url: string, headers = {}) {
			const { dispatch, tenant: sdkTenant } = fakeSdk();
			sdkTenant.mintCredential.mockResolvedValue(credential as never);
			const tenant = await packagedGym().openTenant('tenant-1');
			const reply = await tenant.handle(vendor, { method: 'GET', url, headers });
			const [sent] = (dispatch.mock.calls[0] ?? []) as unknown as [
				{ url: string; headers: Record<string, string> }?,
			];
			return { reply, sent };
		}

		it('goes in the header that the credential names, as Bearer by default', async () => {
			const slack = await signed('slack', { token: 'xoxb-1' }, 'https://slack.com/api/a', {
				Authorization: 'Bearer <access-token>',
				'content-type': 'application/json',
			});
			const named = await signed(
				'apitemplateio',
				{ token: 'atpl-1', header: 'X-API-KEY' },
				'https://api.apitemplate.io/v1/list-templates',
			);

			expect(slack.sent?.headers).toEqual({
				'content-type': 'application/json',
				authorization: 'Bearer xoxb-1',
			});
			expect(named.sent?.headers).toEqual({ 'x-api-key': 'atpl-1' });
		});

		it('goes in the query for Trello, with the other parameters kept', async () => {
			const { sent } = await signed(
				'trello',
				{ apiKey: 'key-1', apiToken: 'token-1', token: 'token-1' },
				'https://api.trello.com/1/boards/b1?fields=name&key=%5BREDACTED%5D#top',
			);

			expect(sent?.url).toBe(
				'https://api.trello.com/1/boards/b1?fields=name&key=key-1&token=token-1',
			);
			expect(sent?.headers).toEqual({});
		});

		it('keeps the other Trello query parameters as written', async () => {
			const { sent } = await signed(
				'trello',
				{ apiKey: 'key 1', apiToken: 'token-1' },
				'https://api.trello.com/1/search?query=a%20b&fields=name,desc&Key=x&k%65y=old',
			);

			expect(sent?.url).toBe(
				'https://api.trello.com/1/search?query=a%20b&fields=name,desc&Key=x&key=key%201&token=token-1',
			);
		});

		it('encodes the Jira basic auth as UTF-8', async () => {
			const { sent } = await signed(
				'jira',
				{ email: 'zoë@acme.test', apiToken: 'jïra-1' },
				'https://tenant-1.atlassian.net/rest/api/2/myself',
				{ Authorization: 'Bearer <access-token>' },
			);

			const basic = Buffer.from('zoë@acme.test:jïra-1', 'utf8').toString('base64');
			expect(sent?.headers).toEqual({ authorization: `Basic ${basic}` });
		});

		it('sends no Jira basic auth when the user ID has a colon', async () => {
			const { sent } = await signed(
				'jira',
				{ email: 'a:b@acme.test', apiToken: 'jira-1' },
				'https://tenant-1.atlassian.net/rest/api/2/myself',
			);

			expect(sent?.headers).toEqual({});
		});

		it('sends both headers that a scheme names, and replaces each one that the node sent', async () => {
			const { sent } = await signed(
				'supabase',
				{ serviceRole: 'role-1' },
				'https://tenant-1.supabase.co/rest/v1/',
				{ APIKEY: 'placeholder', Authorization: 'Bearer placeholder', accept: 'application/json' },
			);

			expect(sent?.headers).toEqual({
				accept: 'application/json',
				apikey: 'role-1',
				authorization: 'Bearer role-1',
			});
		});

		it('sends neither header when the credential lacks one of the two', async () => {
			const { sent } = await signed(
				'rocketchat',
				{ authKey: 'auth-1' },
				'https://tenant-1.rocket.chat/api/v1/me',
				{ accept: 'application/json' },
			);

			expect(sent?.headers).toEqual({ accept: 'application/json' });
		});

		it('does not show the Telegram token when the Gym fails on the request', async () => {
			const { dispatch, tenant: sdkTenant } = fakeSdk();
			sdkTenant.mintCredential.mockResolvedValue({ token: '100:AA-b_c' } as never);
			dispatch.mockRejectedValue(
				new Error('failed on https://api.telegram.org/bot100:AA-b_c/getMe'),
			);
			const tenant = await packagedGym().openTenant('tenant-1');

			const failure = tenant.handle('telegram', {
				method: 'GET',
				url: 'https://api.telegram.org/bot%3Caccess-token%3E/getMe',
			});

			await expect(failure).rejects.toThrow(
				'failed on https://api.telegram.org/bot[REDACTED]/getMe',
			);
			await expect(failure).rejects.not.toThrow('AA-b_c');
		});

		it('keeps an error of the Gym that shows no token', async () => {
			const { dispatch, tenant: sdkTenant } = fakeSdk();
			sdkTenant.mintCredential.mockResolvedValue({ token: '100:AA-b_c' } as never);
			const error = new Error('engine crashed');
			dispatch.mockRejectedValue(error);
			const tenant = await packagedGym().openTenant('tenant-1');

			await expect(
				tenant.handle('telegram', { method: 'GET', url: 'https://api.telegram.org/botx/getMe' }),
			).rejects.toBe(error);
		});

		it('goes in basic auth for Jira, with the email of the account', async () => {
			const { sent } = await signed(
				'jira',
				{ email: 'admin@acme.test', apiToken: 'jira-1', token: 'jira-1' },
				'https://tenant-1.atlassian.net/rest/api/2/myself',
			);

			const basic = Buffer.from('admin@acme.test:jira-1').toString('base64');
			expect(sent?.headers).toEqual({ authorization: `Basic ${basic}` });
		});

		it.each([
			['/bot%3Caccess-token%3E/getMe', '/bot100:AA-b_c/getMe'],
			['/file/bot%3Caccess-token%3E/photos/a.jpg', '/file/bot100:AA-b_c/photos/a.jpg'],
			['/botplaceholder/sendMessage?chat_id=1', '/bot100:AA-b_c/sendMessage?chat_id=1'],
		])('goes in the Telegram path %j', async (path, expected) => {
			const { sent } = await signed(
				'telegram',
				{ token: '100:AA-b_c' },
				`https://api.telegram.org${path}`,
			);

			expect(sent?.url).toBe(`https://api.telegram.org${expected}`);
			expect(sent?.headers).toEqual({});
		});

		it.each(['100:AA/../../_sim', '100:AA%2F_sim', '100:AA?x=1', 'no-bot-id'])(
			'does not go in the Telegram path when it is not a bot token: %j',
			async (token) => {
				const url = 'https://api.telegram.org/bot%3Caccess-token%3E/getMe';
				const { sent } = await signed('telegram', { token }, url);

				expect(sent?.url).toBe(url);
			},
		);

		it('leaves a Telegram path without a bot segment as it is', async () => {
			const url = 'https://api.telegram.org/api/getMe';

			const { sent } = await signed('telegram', { token: '100:AA' }, url);

			expect(sent?.url).toBe(url);
		});

		it('goes in the header without Bearer for a Linear personal API key', async () => {
			const { sent } = await signed(
				'linear',
				{ apiKey: 'lin_api_1', token: 'lin_api_1', access_token: 'lin_oauth_1' },
				'https://api.linear.app/graphql',
			);

			expect(sent?.headers).toEqual({ authorization: 'lin_api_1' });
		});

		it('is the secret key, as Bearer, for Stripe', async () => {
			const { sent } = await signed(
				'stripe',
				{ secretKey: 'sk_test_1', publishableKey: 'pk_test_1' },
				'https://api.stripe.com/v1/customers',
			);

			expect(sent?.headers).toEqual({ authorization: 'Bearer sk_test_1' });
		});

		it('is not sent when the credential lacks a value that the scheme needs', async () => {
			const { sent } = await signed(
				'trello',
				{ apiKey: 'key-1' },
				'https://api.trello.com/1/boards/b1',
			);

			expect(sent?.url).toBe('https://api.trello.com/1/boards/b1');
		});

		it('gives the named values that the credential has', async () => {
			const { tenant: sdkTenant } = fakeSdk();
			sdkTenant.mintCredential.mockResolvedValue({
				domain: 'https://tenant-1.atlassian.net',
				email: '',
				cloudId: 42,
			} as never);
			const tenant = await packagedGym().openTenant('tenant-1');

			await expect(
				tenant.mintedValues('jira', ['domain', 'email', 'cloudId', 'missing']),
			).resolves.toEqual({ domain: 'https://tenant-1.atlassian.net' });
		});
	});

	describe('the ID of a tenant', () => {
		const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

		it('is the given ID when it is a host name label', async () => {
			const { gym } = fakeSdk();
			const id = `agent-test-chat-1-${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`;

			await packagedGym().openTenant(id);

			expect(gym.createTenant).toHaveBeenCalledWith({ id });
		});

		it.each([
			`agent-test-Chat_Ä 1/2--${'f'.repeat(8)}-aaaa-4bbb-8ccc-${'d'.repeat(12)}-${'e'.repeat(8)}-1111-4222-8333-${'4'.repeat(12)}`,
			'-Leading.and.trailing-',
			'___',
			'x'.repeat(64),
		])('is a host name label for the ID %j', (id) => {
			expect(tenantLabel(id)).toMatch(LABEL);
		});

		it('is different for IDs that differ only in characters a label cannot have', () => {
			const labels = ['chat_1', 'chat.1', 'chat 1', 'Chat-1', 'CHAT-1'].map(tenantLabel);

			expect(new Set(labels).size).toBe(labels.length);
		});

		it('is different for long IDs that differ only at the end', () => {
			const prefix = `agent-test-${'a'.repeat(80)}`;

			expect(tenantLabel(`${prefix}-1`)).not.toBe(tenantLabel(`${prefix}-2`));
		});
	});

	describe('a request that is stopped', () => {
		it('does not reach the Gym when it was stopped before it started', async () => {
			const { dispatch, mint } = fakeSdk();
			const tenant = await packagedGym().openTenant('tenant-1');
			mint();

			await expect(
				tenant.handle('slack', request, { signal: AbortSignal.abort() }),
			).rejects.toThrow('The request to the AI Gym was stopped.');

			expect(dispatch).not.toHaveBeenCalled();
		});

		it('does not reach the Gym when it stops while the tenant mints the credential', async () => {
			const { dispatch, mint, tenant: sdkTenant } = fakeSdk();
			const tenant = await packagedGym().openTenant('tenant-1');
			const controller = new AbortController();

			const response = tenant.handle('slack', request, { signal: controller.signal });
			await vi.waitFor(() => expect(sdkTenant.mintCredential).toHaveBeenCalled());
			controller.abort();
			mint();

			await expect(response).rejects.toThrow('The request to the AI Gym was stopped.');
			expect(dispatch).not.toHaveBeenCalled();
		});
	});
});
