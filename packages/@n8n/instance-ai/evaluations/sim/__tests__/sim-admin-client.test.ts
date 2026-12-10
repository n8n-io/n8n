import { routeHosts, SimAdminClient } from '../sim-admin-client';
import type { SimAdminTransport } from '../sim-admin-client';

/** A transport that answers each path with a canned body and records what it was sent. */
function transport(answers: Record<string, unknown>) {
	const calls: Array<{ method: string; path: string; body?: unknown }> = [];
	const send: SimAdminTransport = async (method, path, body) => {
		calls.push({ method, path, body });
		const key = `${method} ${path}`;
		return await Promise.resolve(
			key in answers ? { status: 200, body: answers[key] } : { status: 404, body: { error: key } },
		);
	};
	return { send, calls };
}

describe('SimAdminClient', () => {
	it("reads the tenant's event log as one list", async () => {
		const event = {
			seq: 3,
			service: 'gmail',
			kind: 'request',
			request: { method: 'GET', path: '/gmail/v1/users/me/messages', status: 200 },
		};
		const { send, calls } = transport({ 'GET /_sim/v1/tenants/ev-1/monitor?limit=10000': [event] });

		expect(await new SimAdminClient(send).events('ev-1')).toEqual([event]);
		expect(calls).toHaveLength(1);
	});

	it('posts arrivals to the tenant, each naming the service', async () => {
		const { send, calls } = transport({ 'POST /_sim/v1/tenants/ev-1/events': { applied: 1 } });

		await new SimAdminClient(send).applyEvents('ev-1', 'gmail', [
			{ type: 'deliver_message', params: { to: 'mia@acme.test', subject: 'Hi' } },
		]);

		expect(calls[0].body).toEqual([
			{ service: 'gmail', type: 'deliver_message', params: { to: 'mia@acme.test', subject: 'Hi' } },
		]);
	});

	it('seeds one service with validation and returns the ref map', async () => {
		const world = { world_version: 1, entities: [{ ref: 'table:sales', kind: 'table' }] };
		const { send, calls } = transport({
			'POST /_sim/v1/tenants/ev-1/seed': { report: { warnings: [] } },
			'POST /_gym/v1/ops/get_refs': { refs: { 'table:sales': 'sheet-1' } },
		});

		const refs = await new SimAdminClient(send).seedWorld('ev-1', 'google-sheets', world);

		expect(refs).toEqual({ 'table:sales': 'sheet-1' });
		expect(calls[0].body).toEqual({ world, strict: true, services: ['google-sheets'] });
	});

	it('fails a seed that stored no record for an entity', async () => {
		const world = { world_version: 1, entities: [{ ref: 'table:sales', kind: 'table' }] };
		const { send } = transport({
			'POST /_sim/v1/tenants/ev-1/seed': { report: { warnings: [] } },
			'POST /_gym/v1/ops/get_refs': { refs: {} },
		});

		await expect(
			new SimAdminClient(send).seedWorld('ev-1', 'google-sheets', world),
		).rejects.toThrow('stored no record for table:sales');
	});

	it('discovers services with their credential types and fault flags', async () => {
		const { send } = transport({
			'GET /_gym/v1/resources': { resources: [{ uri: 'gym://services/slack/manifest' }] },
			[`GET /_gym/v1/resources?uri=${encodeURIComponent('gym://services/slack/manifest')}`]: {
				slug: 'slack',
				hosts: ['Slack.com'],
				credential_info: [{ id: 'bot_token', n8n_type: 'slackApi', default: true }],
				fault_flags: [{ name: 'slack.rate_limit', status: 429, description: '' }],
				n8n_nodes: ['n8n-nodes-base.slack@2.7'],
			},
			'GET /_gym/v1/examples/slack': {},
		});

		const services = await new SimAdminClient(send).discover();
		const [slack] = services;

		// This server refuses a tenant that names the generic HTTP service: it does not have it.
		expect(services.map((s) => s.slug)).toEqual(['slack']);

		expect(slack).toMatchObject({
			slug: 'slack',
			hosts: ['slack.com'],
			credentialInfo: [{ id: 'bot_token', n8nType: 'slackApi', isDefault: true }],
			modelProvider: false,
			faultFlags: [{ name: 'slack.rate_limit', status: 429 }],
			example: undefined,
		});
	});

	it('lists the generic HTTP service, with an example, when the server takes a tenant that names it', async () => {
		const { send, calls } = transport({
			'GET /_gym/v1/resources': { resources: [] },
			'POST /_sim/v1/tenants': {},
		});

		const services = await new SimAdminClient(send).discover();

		expect(services).toMatchObject([{ slug: 'http', hosts: [] }]);
		expect(calls[1].body).toMatchObject({ services: ['http'] });
		// The service answers for the hosts of its seeded routes.
		expect(routeHosts(services[0].example)).toEqual(['api.acme-shop.test', 'www.acme-shop.test']);
		expect(routeHosts({ native: {} })).toEqual([]);
	});

	it('fails the discovery when the probe for the generic HTTP service gets a server error', async () => {
		const send: SimAdminTransport = async (_method, path) =>
			await Promise.resolve(
				path === '/_gym/v1/resources'
					? { status: 200, body: { resources: [] } }
					: { status: 503, body: {} },
			);

		await expect(new SimAdminClient(send).discover()).rejects.toThrow('HTTP 503');
	});
});
