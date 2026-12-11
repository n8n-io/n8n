import type { AgentMessage } from '@n8n/agents';
import { toJsonValue, type JSONValue } from '@n8n/utils/json/to-json-value';

import { DOMAIN_TOOL_IDS, ORCHESTRATION_TOOL_IDS } from '../../tools/tool-ids';
import { createInstanceAiContextCueProvider } from '../context-cues';

const EDITING_CUE = 'cue:workflow-builder:keep-node-ids-and-layout';
const AFTER_BUILD_CUE = 'cue:workflow-builder:no-auto-publish';
const EDIT_REQUEST = 'Edit my existing saved workflow and rename the node';
const PUBLISH_REQUEST = 'The build and verification are done. Can the workflow be published?';

const user = (text: string): AgentMessage => ({ role: 'user', content: [{ type: 'text', text }] });

let callCount = 0;

/** A resolved call, with the output as the history stores it. */
const toolCall = (toolName: string, input: JSONValue, output: unknown): AgentMessage => ({
	role: 'assistant',
	content: [
		{
			type: 'tool-call',
			toolCallId: `call-${++callCount}`,
			toolName,
			input,
			state: 'resolved',
			output: toJsonValue(output),
		},
	],
});

/** A call as the tool catalog records it: `call_tool` with the tool it runs. */
const viaToolCatalog = (
	tool: string,
	output: unknown = { success: true },
	args: Record<string, string> = { workflowId: '1' },
) => toolCall('call_tool', { tool, arguments: args }, output);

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
const { VERIFY_BUILT_WORKFLOW } = ORCHESTRATION_TOOL_IDS;

describe('context cue phases with tool catalog calls', () => {
	beforeEach(() => {
		callCount = 0;
		// The provider reads these eval settings. Keep the shell's values out of the test.
		vi.stubEnv('N8N_INSTANCE_AI_CONTEXT_CUE_ABLATE', undefined);
		vi.stubEnv('N8N_INSTANCE_AI_CONTEXT_CUE_THRESHOLD', undefined);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it.each([
		['the workflow code was fetched', [user(EDIT_REQUEST), viaToolCatalog(GET_WORKFLOW_AS_CODE)]],
		[
			'the workflow code was fetched by a former tool name',
			[
				user(EDIT_REQUEST),
				viaToolCatalog('workflows', { success: true }, { action: 'get-as-code', workflowId: '1' }),
			],
		],
		[
			'the workflow code was fetched directly by a former tool name',
			[
				user(EDIT_REQUEST),
				toolCall('workflows', { action: 'get-as-code', workflowId: '1' }, { success: true }),
			],
		],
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
		[
			'a failed fetch',
			viaToolCatalog(GET_WORKFLOW_AS_CODE, {
				workflowId: '1',
				name: '',
				code: '',
				error: 'Workflow not found',
			}),
		],
		['a call that reports no success', viaToolCatalog(GET_WORKFLOW_AS_CODE, { success: false })],
		[
			'a call that the tool catalog did not run because the tool is in the toolset',
			viaToolCatalog(GET_WORKFLOW_AS_CODE, {
				error: `"${GET_WORKFLOW_AS_CODE}" is already in your toolset. Call it directly.`,
			}),
		],
		[
			'a call that the tool catalog did not run because it does not have the tool',
			viaToolCatalog(GET_WORKFLOW_AS_CODE, {
				error: `Tool "${GET_WORKFLOW_AS_CODE}" is not in the tool catalog.`,
				didYouMean: [],
			}),
		],
	])('stays out of the editing phase after %s', async (_, call) => {
		expect(await cueIds([user(EDIT_REQUEST), call])).not.toContain(EDITING_CUE);
	});

	it.each([
		['ran the workflow', viaToolCatalog(RUN_WORKFLOW, { executionId: '1', status: 'success' })],
		[
			'ran the workflow and the execution failed',
			viaToolCatalog(RUN_WORKFLOW, {
				executionId: '1',
				status: 'error',
				error: 'Node "HTTP Request" failed',
			}),
		],
		[
			'verified the workflow, with an `error` key that has no value',
			viaToolCatalog(VERIFY_BUILT_WORKFLOW, {
				success: true,
				status: 'success',
				error: undefined,
			}),
		],
		[
			'verified the workflow by a former tool name',
			viaToolCatalog('verify-built-workflow', { success: true, status: 'success' }),
		],
	])('reaches the after-build phase when call_tool %s', async (_, call) => {
		expect(await cueIds([user(PUBLISH_REQUEST), call])).toContain(AFTER_BUILD_CUE);
	});

	it.each([
		['ran another tool', viaToolCatalog(LIST_WORKFLOWS)],
		[
			'ran the workflow and the user denied the run',
			viaToolCatalog(RUN_WORKFLOW, {
				executionId: '',
				status: 'error',
				denied: true,
				reason: 'User denied the action',
			}),
		],
		[
			'could not read the files for the run',
			viaToolCatalog(RUN_WORKFLOW, { executionId: '', status: 'error', error: 'File not found' }),
		],
	])('stays out of the after-build phase when call_tool %s', async (_, call) => {
		expect(await cueIds([user(PUBLISH_REQUEST), call])).not.toContain(AFTER_BUILD_CUE);
	});
});
