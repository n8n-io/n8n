import type { AgentMessage } from '@n8n/agents';

import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';
import { createInstanceAiContextCueProvider } from '../context-cues';

const CUE_ID = 'cue:workflow-builder:link-node-version-notes';

const user = (text: string): AgentMessage => ({ role: 'user', content: [{ type: 'text', text }] });

const called = (
	toolName: string,
	input: Record<string, string | Record<string, string>>,
): AgentMessage => ({
	role: 'assistant',
	content: [
		{
			type: 'tool-call',
			toolCallId: `${toolName}-${Object.keys(input).join()}`,
			toolName,
			input,
			state: 'resolved',
			output: { success: true },
		},
	],
});

const cuesFor = async (request: string) =>
	await createInstanceAiContextCueProvider()({
		messages: [user(request), called(DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE, { workflowId: '1' })],
		loadedSkillIds: new Set(['workflow-builder']),
		sentCueIds: new Set(),
	});

describe('link-node-version-notes cue', () => {
	it.each([
		'Upgrade the Kafka node to version 2',
		'Downgrade the If node to version 2.3',
		'Change the Set node version to 3.4',
		'Update the Set node version',
		'Bump the HTTP Request node to v4',
		'Bump the Set node to the latest version',
	])('tells the agent to look up the node docs for "%s"', async (request) => {
		const cue = (await cuesFor(request)).find(({ id }) => id === CUE_ID);

		expect(cue?.content).toContain('n8n-docs(action="lookup", intent="node-help"');
	});

	it('is given when the agent fetches the workflow code through call_tool', async () => {
		const entries = await createInstanceAiContextCueProvider()({
			messages: [
				user('Upgrade the Kafka node to version 2'),
				called('call_tool', {
					tool: DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE,
					arguments: { workflowId: '1' },
				}),
			],
			loadedSkillIds: new Set(['workflow-builder']),
			sentCueIds: new Set(),
		});

		expect(entries.map(({ id }) => id)).toContain(CUE_ID);
	});

	it('is given when call_tool names the workflow code tool by a former name', async () => {
		const entries = await createInstanceAiContextCueProvider()({
			messages: [
				user('Upgrade the Kafka node to version 2'),
				called('call_tool', { tool: 'workflows', arguments: { action: 'get-as-code' } }),
			],
			loadedSkillIds: new Set(['workflow-builder']),
			sentCueIds: new Set(),
		});

		expect(entries.map(({ id }) => id)).toContain(CUE_ID);
	});

	it.each([
		[
			'the workflow code fetch failed',
			DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE,
			{ workflowId: '1' },
			{ workflowId: '1', name: '', code: '', error: 'Workflow not found' },
		],
		[
			'call_tool did not find the tool',
			'call_tool',
			{ tool: DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE, arguments: { workflowId: '1' } },
			{ error: 'Tool is not in the tool catalog.', didYouMean: [] },
		],
	])('is not given when %s', async (_, toolName, input, output) => {
		const entries = await createInstanceAiContextCueProvider()({
			messages: [
				user('Upgrade the Kafka node to version 2'),
				{
					role: 'assistant',
					content: [
						{
							type: 'tool-call',
							toolCallId: 'failed-call',
							toolName,
							input,
							state: 'resolved',
							output,
						},
					],
				},
			],
			loadedSkillIds: new Set(['workflow-builder']),
			sentCueIds: new Set(),
		});

		expect(entries.map(({ id }) => id)).not.toContain(CUE_ID);
	});

	it('is not given for an edit that does not change a node version', async () => {
		const entries = await cuesFor('Rename the HTTP Request node');

		const ids = entries.map(({ id }) => id);
		// The editing cues are given, so the version cue is left out on wording, not on phase.
		expect(ids).toContain('cue:workflow-builder:keep-node-ids-and-layout');
		expect(ids).not.toContain(CUE_ID);
	});

	it.each([
		'Switch the HTTP node to another URL',
		'Move the Set node to another branch',
		'Update the Notion page and switch the status',
	])('is not given for "%s"', async (request) => {
		const entries = await cuesFor(request);

		expect(entries.map(({ id }) => id)).not.toContain(CUE_ID);
	});
});
