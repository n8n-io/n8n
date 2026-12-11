import type { AgentMessage } from '@n8n/agents';

import { DOMAIN_TOOL_IDS } from '../../tools/tool-ids';
import { createInstanceAiContextCueProvider } from '../context-cues';

const EDITING_CUE = 'cue:workflow-builder:keep-node-ids-and-layout';
const AFTER_BUILD_CUE = 'cue:workflow-builder:no-auto-publish';
const EDIT_REQUEST = 'Edit my existing saved workflow and rename the node';
const PUBLISH_REQUEST = 'The build and verification are done. Can the workflow be published?';

const user = (text: string): AgentMessage => ({ role: 'user', content: [{ type: 'text', text }] });

let callCount = 0;

/** A call as the tool catalog records it: `call_tool` with the tool it runs. */
const viaToolCatalog = (
	tool: string,
	output: Record<string, string | boolean> = { success: true },
): AgentMessage => ({
	role: 'assistant',
	content: [
		{
			type: 'tool-call',
			toolCallId: `call-${++callCount}`,
			toolName: 'call_tool',
			input: { tool, arguments: { workflowId: '1' } },
			state: 'resolved',
			output,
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

const { BUILD_WORKFLOW, GET_WORKFLOW_AS_CODE, LIST_WORKFLOWS, RUN_WORKFLOW } = DOMAIN_TOOL_IDS;

describe('context cue phases with tool catalog calls', () => {
	it.each([
		['the workflow code was fetched', [user(EDIT_REQUEST), viaToolCatalog(GET_WORKFLOW_AS_CODE)]],
		[
			'the workflow was saved in an earlier turn',
			[user('Build a Kafka workflow'), viaToolCatalog(BUILD_WORKFLOW), user(EDIT_REQUEST)],
		],
		[
			'the workflow was saved twice in this turn',
			[user(EDIT_REQUEST), viaToolCatalog(BUILD_WORKFLOW), viaToolCatalog(BUILD_WORKFLOW)],
		],
	])('reaches the editing phase when %s', async (_, messages) => {
		expect(await cueIds(messages)).toContain(EDITING_CUE);
	});

	it.each([
		['the first save of a new workflow', viaToolCatalog(BUILD_WORKFLOW)],
		['another tool', viaToolCatalog(LIST_WORKFLOWS)],
		['a failed fetch', viaToolCatalog(GET_WORKFLOW_AS_CODE, { success: false })],
		[
			'a tool that the catalog does not have',
			viaToolCatalog(GET_WORKFLOW_AS_CODE, { error: 'Tool is not in the tool catalog.' }),
		],
	])('stays out of the editing phase after %s', async (_, call) => {
		expect(await cueIds([user(EDIT_REQUEST), call])).not.toContain(EDITING_CUE);
	});

	it('reaches the after-build phase when call_tool ran the workflow', async () => {
		const ids = await cueIds([user(PUBLISH_REQUEST), viaToolCatalog(RUN_WORKFLOW)]);

		expect(ids).toContain(AFTER_BUILD_CUE);
	});

	it('stays out of the after-build phase when call_tool ran another tool', async () => {
		const ids = await cueIds([user(PUBLISH_REQUEST), viaToolCatalog(LIST_WORKFLOWS)]);

		expect(ids).not.toContain(AFTER_BUILD_CUE);
	});
});
