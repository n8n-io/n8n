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

/** A saved workflow, then an edit request that fetched and saved its code again. */
async function cueIdsForEdit(request: string, edited: AgentMessage[]) {
	const provider = createInstanceAiContextCueProvider();
	const entries = await provider({
		messages: [
			user('Build a workflow that reads orders from Kafka'),
			called(DOMAIN_TOOL_IDS.BUILD_WORKFLOW, { code: '' }),
			user(request),
			called(DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE, { workflowId: '1' }),
			...edited,
		],
		loadedSkillIds: new Set(['workflow-builder']),
		sentCueIds: new Set(),
	});
	return entries.map(({ id }) => id);
}

describe('workflow builder cue retrieval', () => {
	it('gives the version rule while editing a saved workflow', async () => {
		const ids = await cueIdsForEdit('Rename the HTTP Request node', []);

		expect(ids).toContain('cue:workflow-builder:keep-node-ids-and-layout');
		expect(ids).not.toContain('cue:workflow-builder:version-change-reply');
	});

	it.each([
		'Upgrade the Kafka node to version 2',
		'Update the Slack node to the newest version',
		'Migrate the IF node to v2',
		'Downgrade the HTTP Request node to an older version',
	])('gives the reply rule after a save for "%s"', async (request) => {
		const ids = await cueIdsForEdit(request, [
			called(DOMAIN_TOOL_IDS.BUILD_WORKFLOW, { code: '', workflowId: '1' }),
		]);

		expect(ids).toContain('cue:workflow-builder:version-change-reply');
	});

	it('does not give the reply rule before the save', async () => {
		const provider = createInstanceAiContextCueProvider();
		const entries = await provider({
			messages: [user('Upgrade the Kafka node to version 2')],
			loadedSkillIds: new Set(['workflow-builder']),
			sentCueIds: new Set(),
		});

		expect(entries.map(({ id }) => id)).not.toContain('cue:workflow-builder:version-change-reply');
	});
});
