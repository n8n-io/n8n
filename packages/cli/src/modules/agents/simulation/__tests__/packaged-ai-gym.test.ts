import type { Logger } from '@n8n/backend-common';
import { LOWEST_SHUTDOWN_PRIORITY, ShutdownMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { PackagedAiGym } from '../gym/packaged-ai-gym';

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
		listMcpServers: vi.fn(async (): Promise<Array<{ slug: string; hosts: string[] }>> => []),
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

	describe('the MCP servers that the Gym lists', () => {
		const vendors = [
			{ slug: 'linear', hosts: ['api.linear.app', 'mcp.linear.app'] },
			{ slug: 'pipedrive', hosts: ['api.pipedrive.io', '*.pipedrive.io'] },
			{ slug: 'jira', hosts: ['mcp.atlassian.com'] },
			{ slug: 'confluence', hosts: ['mcp.atlassian.com'] },
			{ slug: 'supabase', hosts: ['mcp.supabase.com'] },
		];
		const servers = [
			{ slug: 'supabase', hosts: ['mcp.supabase.com'] },
			{ slug: 'linear', hosts: ['MCP.Linear.app'] },
			{ slug: 'pipedrive', hosts: ['api.pipedrive.io', '*.pipedrive.io'] },
			{ slug: 'jira', hosts: ['mcp.atlassian.com'] },
			{ slug: 'confluence', hosts: ['mcp.atlassian.com'] },
			{ slug: 'not-in-manifest', hosts: ['mcp.unknown.example'] },
		];

		async function loaded() {
			const { gym } = fakeSdk();
			gym.manifest.mockResolvedValue({ vendors });
			gym.listMcpServers.mockResolvedValue(servers);
			return packagedGym();
		}

		it('serves each exact host of a listed vendor on /mcp', async () => {
			const packaged = await loaded();

			await expect(packaged.mcpServerForHost('mcp.linear.app:443')).resolves.toEqual({
				vendor: 'linear',
				url: 'https://mcp.linear.app/mcp',
			});
			await expect(packaged.mcpServerForHost('api.pipedrive.io')).resolves.toEqual({
				vendor: 'pipedrive',
				url: 'https://api.pipedrive.io/mcp',
			});
			await expect(packaged.mcpServerHosts()).resolves.toEqual([
				'mcp.linear.app',
				'api.pipedrive.io',
			]);
		});

		it.each([
			['a host that only a wildcard covers', 'acme.pipedrive.io'],
			['a host that two vendors list', 'mcp.atlassian.com'],
			['a host of a vendor that the manifest does not list', 'mcp.unknown.example'],
			['a host that no MCP server has', 'api.linear.app'],
			['a vendor whose MCP server rejects the minted token', 'mcp.supabase.com'],
		])('serves no MCP server for %s', async (_case, host) => {
			const packaged = await loaded();

			await expect(packaged.mcpServerForHost(host)).resolves.toBeUndefined();
		});

		it('does not send /mcp of a host without a listed MCP server to the Gym', async () => {
			const { gym, dispatch, mint } = fakeSdk();
			gym.manifest.mockResolvedValue({ vendors });
			gym.listMcpServers.mockResolvedValue(servers);
			const tenant = await packagedGym().openTenant('tenant-1');
			mint();

			await expect(
				tenant.handle('pipedrive', { method: 'POST', url: 'https://acme.pipedrive.io/mcp' }),
			).resolves.toBeUndefined();
			await expect(
				tenant.handle('linear', { method: 'POST', url: 'https://mcp.linear.app/mcp' }),
			).resolves.toMatchObject({ statusCode: 200 });
			expect(dispatch).toHaveBeenCalledTimes(1);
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
