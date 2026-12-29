type Handler = (input: unknown, ctx: unknown) => Promise<unknown>;
type Tools = Record<string, Handler>;

// The model's part of a session: what it does with the tools it was given.
let session: (tools: Tools) => Promise<void>;

vi.mock('../../../src', () => ({
	createEvalAgent: () => {
		const tools: Tools = {};
		return {
			tool(list: Array<{ name: string; handler: Handler }>) {
				for (const tool of list) tools[tool.name] = tool.handler;
			},
			generate: async () => await session(tools),
		};
	},
}));

import { mock } from 'vitest-mock-extended';

import { authorCase, authorScenario } from '../data-author';
import type { SimAdminClient, SimService } from '../sim-admin-client';

const slack: SimService = {
	slug: 'slack',
	hosts: ['slack.com'],
	credentialInfo: [{ id: 'bot', n8nType: 'slackApi', isDefault: true }],
	modelProvider: false,
	faultFlags: [],
	events: [],
};

const world = JSON.stringify({ entities: [{ ref: 'channel:orders', kind: 'channel' }] });
const scenario = { name: 'a', description: '', dataSetup: 'one order', successCriteria: '' };

describe('data author', () => {
	let admin: ReturnType<typeof mock<SimAdminClient>>;
	const request = vi.fn();

	beforeEach(() => {
		vi.clearAllMocks();
		admin = mock<SimAdminClient>();
		admin.createTenant.mockResolvedValue();
		admin.deleteTenant.mockResolvedValue();
		admin.seedWorld.mockResolvedValue({ 'channel:orders': 'C9' });
		admin.refsByService.mockResolvedValue({ slack: { 'channel:orders': 'C9' } });
		admin.applyEvents.mockResolvedValue();
		request.mockResolvedValue({ status: 200, body: { ok: true, channels: [] } });
	});

	it('takes the answer that loads into a fresh tenant, after one that did not', async () => {
		const check = vi
			.fn()
			.mockResolvedValueOnce({ errors: [{ service: 'slack', message: 'unknown field' }], refs: {} })
			.mockResolvedValueOnce({ errors: [], refs: { 'channel:orders': 'C9' } });
		const replies: unknown[] = [];
		session = async (tools) => {
			const answer = { worlds: [{ service: 'slack', world }], ids: [], gaps: [] };
			replies.push(await tools.submit(answer, {}));
			replies.push(await tools.submit({ ...answer, gaps: ['slack: no topic'] }, {}));
		};

		const authored = await authorCase(
			{ admin, request },
			{ services: [slack], userRequest: 'Tell #orders', scenarios: [scenario], check },
		);

		expect(replies[0]).toContain('unknown field');
		expect(replies[1]).toContain('Accepted');
		expect(authored.gaps).toEqual(['slack: no topic']);
		expect(authored.refs).toEqual({ 'channel:orders': 'C9' });
	});

	it('fails when the session ends with no accepted answer', async () => {
		session = async () => {};

		await expect(
			authorCase(
				{ admin, request },
				{ services: [slack], userRequest: 'Tell #orders', scenarios: [scenario], check: vi.fn() },
			),
		).rejects.toThrow('no accepted answer');
	});

	it('reads the loaded data back through the service API of the scratch tenant, and drops the tenant at the end', async () => {
		let before: unknown;
		let action: unknown;
		session = async (tools) => {
			before = await tools.call_api(
				{ method: 'GET', url: 'https://slack.com/api/x', headers: [], body: '' },
				{},
			);
			await tools.load_data({ worlds: [] }, {});
			await tools.call_api(
				{
					method: 'GET',
					url: 'https://slack.com/api/conversations.list',
					headers: [{ name: 'authorization', value: 'Bearer t' }],
					body: '',
				},
				{},
			);
			action = await tools.do_action(
				{ service: 'slack', type: 'post_message', params: '{"channel":"channel:orders"}' },
				{},
			);
			await tools.submit({ worlds: [], arrivals: [], faults: [], notes: '', gaps: [] }, {});
		};

		await authorScenario(
			{ admin, request },
			{
				services: [slack],
				caseWorlds: { slack: JSON.parse(world) },
				caseIds: [],
				userRequest: 'Tell #orders',
				scenario,
				check: vi.fn().mockResolvedValue({ errors: [], refs: {} }),
			},
		);

		expect(before).toContain('load_data first');
		const tenant = admin.createTenant.mock.calls[0][0];
		expect(request).toHaveBeenCalledWith({
			tenant,
			method: 'GET',
			url: 'https://slack.com/api/conversations.list',
			headers: { authorization: 'Bearer t' },
			body: undefined,
		});
		// A world ref in an action's params is the id the service gave the record.
		expect(admin.applyEvents).toHaveBeenCalledWith(tenant, 'slack', [
			{ type: 'post_message', params: { channel: 'C9' } },
		]);
		expect(action).toBe('It worked.');
		expect(admin.deleteTenant).toHaveBeenCalledWith(tenant);
	});
});
