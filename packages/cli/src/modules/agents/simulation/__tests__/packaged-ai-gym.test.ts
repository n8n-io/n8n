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

	describe('a request that is stopped', () => {
		it('sends the request to the Gym when nothing stops it', async () => {
			const { dispatch, mint } = fakeSdk();
			const tenant = await packagedGym().openTenant('tenant-1');
			mint();

			const response = await tenant.handle('slack', request, {
				signal: new AbortController().signal,
			});

			expect(response).toMatchObject({ statusCode: 200 });
			expect(dispatch).toHaveBeenCalledWith(
				expect.objectContaining({ headers: { authorization: 'Bearer minted-token' } }),
			);
		});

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
