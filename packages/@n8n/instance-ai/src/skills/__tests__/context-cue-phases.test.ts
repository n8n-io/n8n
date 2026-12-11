import type { AgentMessage } from '@n8n/agents';

import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';
import { createInstanceAiContextCueProvider } from '../context-cues';

const user = (text: string): AgentMessage => ({ role: 'user', content: [{ type: 'text', text }] });

/** A call as the tool catalog records it: `call_tool` with the tool it runs. */
const viaToolCatalog = (tool: string, args: Record<string, string>): AgentMessage => ({
	role: 'assistant',
	content: [
		{
			type: 'tool-call',
			toolCallId: `${tool}-${Object.keys(args).join()}`,
			toolName: 'call_tool',
			input: { tool, arguments: args },
			state: 'resolved',
			output: { success: true },
		},
	],
});

async function cueIds(messages: AgentMessage[]) {
	const provider = createInstanceAiContextCueProvider();
	const entries = await provider({
		messages,
		loadedSkillIds: new Set(['workflow-builder']),
		sentCueIds: new Set(),
	});
	return entries.map(({ id }) => id);
}

describe('context cue phases with tool catalog calls', () => {
	it('reaches the editing phase when call_tool fetched the workflow code', async () => {
		const ids = await cueIds([
			user('Rename the HTTP Request node'),
			viaToolCatalog(DOMAIN_TOOL_IDS.GET_WORKFLOW_AS_CODE, { workflowId: '1' }),
		]);

		expect(ids).toContain('cue:workflow-builder:keep-node-ids-and-layout');
	});

	it('reaches the editing phase when call_tool saved the workflow in an earlier turn', async () => {
		const ids = await cueIds([
			user('Build a workflow that reads orders from Kafka'),
			viaToolCatalog(DOMAIN_TOOL_IDS.BUILD_WORKFLOW, { filePath: 'src/workflows/a.workflow.ts' }),
			user('Edit my existing saved workflow and rename the node'),
		]);

		expect(ids).toContain('cue:workflow-builder:keep-node-ids-and-layout');
	});

	it('stays out of the editing phase when call_tool ran another tool', async () => {
		const ids = await cueIds([
			user('Rename the HTTP Request node'),
			viaToolCatalog(DOMAIN_TOOL_IDS.LIST_WORKFLOWS, { query: 'orders' }),
		]);

		expect(ids).not.toContain('cue:workflow-builder:keep-node-ids-and-layout');
	});
});
