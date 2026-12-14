import type { AgentMessage } from '@n8n/agents';

import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';
import { createInstanceAiContextCueProvider } from '../context-cues';

const CUE_ID = 'cue:workflow-builder:link-node-version-notes';

const user = (text: string): AgentMessage => ({ role: 'user', content: [{ type: 'text', text }] });

const called = (toolName: string, input: Record<string, string>): AgentMessage => ({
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
		messages: [
			user('Build a workflow that reads orders from Kafka'),
			called(DOMAIN_TOOL_IDS.BUILD_WORKFLOW, { code: '' }),
			user(request),
			called(DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE, { workflowId: '1' }),
		],
		loadedSkillIds: new Set(['workflow-builder']),
		sentCueIds: new Set(),
	});

describe('link-node-version-notes cue', () => {
	it.each([
		'Upgrade the Kafka node to version 2',
		'Downgrade the If node to version 2.3',
		'Change the Set node version to 3.4',
	])('tells the agent to look up the node docs for "%s"', async (request) => {
		const cue = (await cuesFor(request)).find(({ id }) => id === CUE_ID);

		expect(cue?.content).toContain('n8n-docs(action="lookup", intent="node-help"');
	});

	it('is not given for an edit that does not change a node version', async () => {
		const entries = await cuesFor('Rename the HTTP Request node');

		expect(entries.map(({ id }) => id)).not.toContain(CUE_ID);
	});
});
