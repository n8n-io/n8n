import type { AgentMessage } from '@n8n/agents';

import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';
import { createInstanceAiContextCueProvider } from '../context-cues';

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

describe('workflow builder cue retrieval', () => {
	it('gives the node version rule when an edit fetches the code of a saved workflow', async () => {
		const provider = createInstanceAiContextCueProvider();
		const entries = await provider({
			messages: [
				user('Build a workflow that reads orders from Kafka'),
				called(DOMAIN_TOOL_IDS.BUILD_WORKFLOW, { code: '' }),
				user('Rename the HTTP Request node'),
				called(DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE, { workflowId: '1' }),
			],
			loadedSkillIds: new Set(['workflow-builder']),
			sentCueIds: new Set(),
		});

		const editCue = entries.find(
			({ id }) => id === 'cue:workflow-builder:keep-node-ids-and-layout',
		);
		expect(editCue?.content).toContain('every node `version` exactly as `get_workflow_as_code`');
	});
});
