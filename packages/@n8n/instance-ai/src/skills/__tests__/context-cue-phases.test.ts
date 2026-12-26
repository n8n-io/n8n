import type { AgentMessage } from '@n8n/agents';
import { TOOL_CATALOG_CALL_TOOL_NAME } from '@n8n/api-types';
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

type CallTool = (tool: string, output?: unknown, args?: Record<string, string>) => AgentMessage;

/** A call of the tool by its own name. */
const directly: CallTool = (tool, output = { success: true }, args = { workflowId: '1' }) =>
	toolCall(tool, args, output);

/** A call as the tool catalog records it: `call_tool` with the tool it runs. */
const viaToolCatalog: CallTool = (tool, output = { success: true }, args = { workflowId: '1' }) =>
	toolCall(TOOL_CATALOG_CALL_TOOL_NAME, { tool, arguments: args }, output);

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

beforeEach(() => {
	callCount = 0;
	// The provider reads these eval settings. Keep the shell's values out of the test.
	vi.stubEnv('N8N_INSTANCE_AI_CONTEXT_CUE_ABLATE', undefined);
	vi.stubEnv('N8N_INSTANCE_AI_CONTEXT_CUE_THRESHOLD', undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe.each([
	['a direct call', directly],
	['a call_tool call', viaToolCatalog],
])('context cue phases with %s', (_, call) => {
	it.each([
		['the workflow code was fetched', () => [user(EDIT_REQUEST), call(GET_WORKFLOW_AS_CODE)]],
		[
			'the workflow code was fetched by a former tool name',
			() => [
				user(EDIT_REQUEST),
				call('workflows', { success: true }, { action: 'get-as-code', workflowId: '1' }),
			],
		],
		[
			'the workflow was saved in an earlier turn',
			() => [user('Build a Kafka workflow'), call(BUILD_WORKFLOW), user(EDIT_REQUEST)],
		],
		[
			'the workflow was saved twice in this turn',
			() => [user(EDIT_REQUEST), call(BUILD_WORKFLOW), call(BUILD_WORKFLOW)],
		],
	])('reaches the editing phase when %s', async (_, messages) => {
		expect(await cueIds(messages())).toContain(EDITING_CUE);
	});

	it.each([
		['the first save of a new workflow', () => call(BUILD_WORKFLOW)],
		['another tool', () => call(LIST_WORKFLOWS)],
		[
			'a failed fetch',
			() =>
				call(GET_WORKFLOW_AS_CODE, {
					workflowId: '1',
					name: '',
					code: '',
					error: 'Workflow not found',
				}),
		],
		['a call that reports no success', () => call(GET_WORKFLOW_AS_CODE, { success: false })],
	])('stays out of the editing phase after %s', async (_, message) => {
		expect(await cueIds([user(EDIT_REQUEST), message()])).not.toContain(EDITING_CUE);
	});

	it.each([
		['ran the workflow', () => call(RUN_WORKFLOW, { executionId: '1', status: 'success' })],
		[
			'ran the workflow and the execution failed',
			() =>
				call(RUN_WORKFLOW, {
					executionId: '1',
					status: 'error',
					error: 'Node "HTTP Request" failed',
				}),
		],
		[
			'verified the workflow, with an `error` key that has no value',
			() =>
				call(VERIFY_BUILT_WORKFLOW, {
					success: true,
					status: 'success',
					error: undefined,
				}),
		],
		[
			'verified the workflow by a former tool name',
			() => call('verify-built-workflow', { success: true, status: 'success' }),
		],
	])('reaches the after-build phase when the agent %s', async (_, message) => {
		expect(await cueIds([user(PUBLISH_REQUEST), message()])).toContain(AFTER_BUILD_CUE);
	});

	it.each([
		['ran another tool', () => call(LIST_WORKFLOWS)],
		[
			'ran the workflow and the user denied the run',
			() =>
				call(RUN_WORKFLOW, {
					executionId: '',
					status: 'error',
					denied: true,
					reason: 'User denied the action',
				}),
		],
		[
			'could not read the files for the run',
			() => call(RUN_WORKFLOW, { executionId: '', status: 'error', error: 'File not found' }),
		],
	])('stays out of the after-build phase when the agent %s', async (_, message) => {
		expect(await cueIds([user(PUBLISH_REQUEST), message()])).not.toContain(AFTER_BUILD_CUE);
	});
});

describe('context cue phases with a call_tool call that the tool catalog did not run', () => {
	const inToolset = (tool: string) => ({
		error: `"${tool}" is already in your toolset. Call it directly.`,
	});
	const notInCatalog = (tool: string) => ({
		error: `Tool "${tool}" is not in the tool catalog.`,
		didYouMean: [],
	});

	it.each([
		['the tool is in the toolset', inToolset],
		['the tool catalog does not have the tool', notInCatalog],
	])('stays out of the after-build phase when %s', async (_, reply) => {
		const message = viaToolCatalog(RUN_WORKFLOW, reply(RUN_WORKFLOW));
		expect(await cueIds([user(PUBLISH_REQUEST), message])).not.toContain(AFTER_BUILD_CUE);
	});

	it.each([
		['the tool is in the toolset', inToolset],
		['the tool catalog does not have the tool', notInCatalog],
	])('does not count a save in an earlier turn when %s', async (_, reply) => {
		const messages = [
			user('Build a Kafka workflow'),
			viaToolCatalog(BUILD_WORKFLOW, reply(BUILD_WORKFLOW)),
			user(EDIT_REQUEST),
		];
		expect(await cueIds(messages)).not.toContain(EDITING_CUE);
	});
});
