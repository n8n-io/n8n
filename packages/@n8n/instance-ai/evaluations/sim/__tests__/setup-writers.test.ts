vi.mock('../../../src', () => ({ createEvalAgent: vi.fn() }));

import { createEvalAgent } from '../../../src';
import type { ExecutionScenario } from '../../types';
import type { SimService } from '../sim-admin-client';
import { pickServices, writeScenarioChanges, writeTriggerInput } from '../setup-writers';

const generate = vi.fn();
vi.mocked(createEvalAgent).mockReturnValue({
	structuredOutput: () => ({ generate }),
} as unknown as ReturnType<typeof createEvalAgent>);

const slack: SimService = {
	slug: 'slack',
	hosts: ['slack.com'],
	credentialInfo: [],
	modelProvider: false,
	faultFlags: [],
};

const scenario: ExecutionScenario = {
	name: 'happy-path',
	description: 'a message arrives',
	dataSetup: 'one message in #general',
	successCriteria: 'the message is forwarded',
};

const changes = (arrivalParams: string) => ({
	worlds: [{ service: 'slack', world: '{"world_version":1}' }],
	arrivals: [{ service: 'slack', type: 'post_message', params: arrivalParams }],
	faults: [],
	notes: '',
});

const scenarioInput = {
	services: [slack],
	caseWorlds: { slack: { world_version: 1 } },
	userRequest: 'Forward Slack messages',
	scenario,
};

beforeEach(() => generate.mockReset());

describe('pickServices', () => {
	it('keeps only slugs of the list, each once', async () => {
		generate.mockResolvedValue({ structuredOutput: { services: ['slack', 'acme-crm', 'slack'] } });

		const picked = await pickServices({
			services: [slack],
			userRequest: 'Forward Slack messages',
			scenarios: [scenario],
		});

		expect(picked).toEqual(['slack']);
	});
});

describe('writeScenarioChanges', () => {
	it('refuses an arrival whose params are not a JSON object', async () => {
		generate.mockResolvedValue({ structuredOutput: changes('not json') });

		await expect(writeScenarioChanges(scenarioInput)).rejects.toThrow(
			/post_message.*not a JSON object/,
		);
	});

	it('shows the writer its failed try with the seeding errors', async () => {
		generate.mockResolvedValue({ structuredOutput: changes('{"text":"hi"}') });

		const written = await writeScenarioChanges({
			...scenarioInput,
			previous: { answer: { worlds: {} }, errors: 'slack: channel not found' },
		});

		expect(String(generate.mock.calls[0][0])).toContain('slack: channel not found');
		expect(written.worlds).toEqual({ slack: { world_version: 1 } });
		expect(written.arrivals).toEqual([
			{ service: 'slack', type: 'post_message', params: { text: 'hi' } },
		]);
	});
});

describe('writeTriggerInput', () => {
	const workflow = {
		id: 'wf-1',
		name: 'wf',
		nodes: [
			{ name: 'Slack Trigger', type: 'n8n-nodes-base.slackTrigger' },
			{ name: 'Schedule', type: 'n8n-nodes-base.scheduleTrigger' },
		],
		connections: {},
		active: false,
		versionId: 'v1',
	};
	const triggerInput = {
		workflow,
		triggerNodes: ['Slack Trigger', 'Schedule'],
		scenario,
		refs: { 'channel:general': 'channel:C123' },
		state: { slack: { channels: [{ id: 'C123', name: 'general' }] } },
		timeZone: 'America/New_York',
	};

	it('shows the writer the bare ids the vendor uses', async () => {
		generate.mockResolvedValue({ structuredOutput: { startNode: 'Schedule', items: ['{}'] } });

		await writeTriggerInput(triggerInput);

		const prompt = String(generate.mock.calls[0][0]);
		expect(prompt).toContain('"channel:general":"C123"');
	});

	it('tells the writer the time of the run where the workflow runs', async () => {
		generate.mockResolvedValue({ structuredOutput: { startNode: 'Schedule', items: ['{}'] } });

		await writeTriggerInput(triggerInput);

		expect(String(generate.mock.calls.at(-1)?.[0])).toMatch(
			/## Time of the run\n\n\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d-0[45]:00 \(\w+day, America\/New_York\)/,
		);
	});

	it('takes the fields of an item that the writer gives as a whole n8n item', async () => {
		generate.mockResolvedValue({
			structuredOutput: {
				startNode: 'Schedule',
				items: [
					'{"json":{"customer_id":"CUST-1"}}',
					'{"json":"a field named json"}',
					'{"json":{"name":"Ana"},"binary":{"cv":{"fileName":"cv.pdf","mimeType":"application/pdf","text":"CV"}}}',
				],
			},
		});

		await expect(writeTriggerInput(triggerInput)).resolves.toEqual({
			startNode: 'Schedule',
			items: [
				{ customer_id: 'CUST-1' },
				{ json: 'a field named json' },
				{
					name: 'Ana',
					binary: { cv: { fileName: 'cv.pdf', mimeType: 'application/pdf', text: 'CV' } },
				},
			],
		});
	});

	it('refuses a start node that is not one of the triggers', async () => {
		generate.mockResolvedValue({ structuredOutput: { startNode: 'Webhook', items: ['{}'] } });

		await expect(writeTriggerInput(triggerInput)).rejects.toThrow(/Webhook/);
	});
});
