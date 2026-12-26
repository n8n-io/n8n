/**
 * Runs workflow tools end to end with the real workflow runner and real node classes. The
 * unit and runtime tests spy on the runner, so they do not prove the chain that a real run
 * uses: Respond to Webhook `sendResponse`, the lifecycle hook, `resolveResponsePromise`, and
 * the capture in `CallableWorkflowRunner`.
 */
import { createActiveWorkflow, createTeamProject, testDb } from '@n8n/backend-test-utils';
import { SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS } from '@n8n/api-types';
import type { Project } from '@n8n/db';
import { Container } from '@n8n/di';
import type { DirectoryLoader } from 'n8n-core';
import { If } from 'n8n-nodes-base/nodes/If/If.node';
import { RespondToWebhook } from 'n8n-nodes-base/nodes/RespondToWebhook/RespondToWebhook.node';
import { Set as SetNode } from 'n8n-nodes-base/nodes/Set/Set.node';
import { Webhook } from 'n8n-nodes-base/nodes/Webhook/Webhook.node';
import {
	CHAT_TRIGGER_NODE_TYPE,
	type IConnections,
	type INode,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import { randomUUID } from 'node:crypto';
import { mock } from 'vitest-mock-extended';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { CallableWorkflowRunner } from '@/workflows/callable/callable-workflow-runner.service';

import * as utils from '../shared/utils';

utils.setupTestServer({ endpointGroups: [] });

const RUN_OPTIONS = { waitMs: 30_000, supportedTriggers: SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS };

/**
 * The Chat Trigger lives in the AI nodes package, which does not export it. A pinned trigger
 * does not execute, so a node type with the same name and no logic is enough here.
 */
class PinnedChatTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Chat Trigger',
		name: CHAT_TRIGGER_NODE_TYPE,
		group: ['trigger'],
		version: [1, 1.1, 1.2, 1.3, 1.4],
		description: 'Stands in for the Chat Trigger in a pinned run',
		defaults: { name: 'When chat message received' },
		inputs: [],
		outputs: ['main'],
		// Respond to Webhook reads `options.responseMode` of the Chat Trigger.
		properties: [
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{ displayName: 'Response Mode', name: 'responseMode', type: 'string', default: '' },
				],
			},
		],
	};
}

const node = (
	name: string,
	type: string,
	typeVersion: number,
	parameters: INode['parameters'] = {},
): INode => ({ id: randomUUID(), name, type, typeVersion, position: [0, 0], parameters });

const main = (from: string, to: string, output = 0): IConnections => ({
	[from]: { main: Object.assign([], { [output]: [{ node: to, type: 'main', index: 0 }] }) },
});

const respondJson = (name: string, body: string) =>
	node(name, 'n8n-nodes-base.respondToWebhook', 1.5, {
		respondWith: 'json',
		responseBody: body,
	});

const setField = (name: string, field: string, value: string) =>
	node(name, 'n8n-nodes-base.set', 3.4, {
		assignments: { assignments: [{ id: randomUUID(), name: field, value, type: 'string' }] },
		options: {},
	});

let project: Project;

beforeAll(async () => {
	await utils.initNodeTypes({
		// The trigger is pinned and does not execute, so its description is enough.
		'n8n-nodes-base.webhook': {
			type: { description: new Webhook().description } satisfies INodeType,
			sourcePath: '',
		},
		'n8n-nodes-base.respondToWebhook': { type: new RespondToWebhook(), sourcePath: '' },
		'n8n-nodes-base.if': { type: new If(), sourcePath: '' },
		'n8n-nodes-base.set': { type: new SetNode(), sourcePath: '' },
		[CHAT_TRIGGER_NODE_TYPE]: { type: new PinnedChatTrigger(), sourcePath: '' },
	});
	// `initNodeTypes` registers a loader for `n8n-nodes-base` only.
	const chatTrigger = { type: new PinnedChatTrigger(), sourcePath: '' };
	const langchainLoader = mock<DirectoryLoader>();
	langchainLoader.getNode.mockReturnValue(chatTrigger);
	Object.assign(langchainLoader, { known: { nodes: { chatTrigger: {} }, credentials: {} } });
	Container.get(LoadNodesAndCredentials).loaders['@n8n/n8n-nodes-langchain'] = langchainLoader;
	project = await createTeamProject('Real runs');
});

beforeEach(async () => {
	await testDb.truncate(['ExecutionEntity']);
});

async function runTool(nodes: INode[], connections: IConnections, input: unknown) {
	const workflow = await createActiveWorkflow({ nodes, connections }, project);
	const result = await Container.get(CallableWorkflowRunner).run(
		project.id,
		workflow.id,
		input,
		RUN_OPTIONS,
	);
	if ('finished' in result) await result.finished;
	return result;
}

describe('CallableWorkflowRunner real runs', () => {
	it('returns the Respond to Webhook body for a Webhook in responseNode mode', async () => {
		const result = await runTool(
			[
				node('Webhook', 'n8n-nodes-base.webhook', 2, { responseMode: 'responseNode' }),
				setField('Set', 'raw', 'not the response'),
				respondJson('Respond to Webhook', '={{ { "echoed": $("Webhook").item.json.body.name } }}'),
			],
			{ ...main('Webhook', 'Set'), ...main('Set', 'Respond to Webhook') },
			{ body: { name: 'Ada' } },
		);

		expect(result).toMatchObject({ status: 'success', output: [{ echoed: 'Ada' }] });
	});

	it('returns the last node items when an IF skips Respond to Webhook', async () => {
		const result = await runTool(
			[
				node('Webhook', 'n8n-nodes-base.webhook', 2, { responseMode: 'responseNode' }),
				node('If', 'n8n-nodes-base.if', 2.2, {
					conditions: {
						options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
						conditions: [
							{
								id: randomUUID(),
								leftValue: '={{ $json.body.respond }}',
								rightValue: '',
								operator: { type: 'boolean', operation: 'true', singleValue: true },
							},
						],
						combinator: 'and',
					},
					options: {},
				}),
				respondJson('Respond to Webhook', '{"responded": true}'),
				setField('Skipped', 'path', 'false branch'),
			],
			{
				...main('Webhook', 'If'),
				If: {
					main: [
						[{ node: 'Respond to Webhook', type: 'main', index: 0 }],
						[{ node: 'Skipped', type: 'main', index: 0 }],
					],
				},
			},
			{ body: { respond: false } },
		);

		expect(result).toMatchObject({ status: 'success' });
		expect(result).toHaveProperty('output', [expect.objectContaining({ path: 'false branch' })]);
	});

	it('returns the first item for a Webhook in lastNode mode with the default Response Data', async () => {
		const result = await runTool(
			[
				node('Webhook', 'n8n-nodes-base.webhook', 2, { responseMode: 'lastNode' }),
				setField('Set', 'answer', '42'),
			],
			main('Webhook', 'Set'),
			{ body: {} },
		);

		expect(result).toMatchObject({ status: 'success', output: [{ answer: '42' }] });
	});

	it('returns the Respond to Webhook body for a Chat Trigger in responseNode mode', async () => {
		const result = await runTool(
			[
				node('When chat message received', CHAT_TRIGGER_NODE_TYPE, 1.4, {
					options: { responseMode: 'responseNode' },
				}),
				respondJson('Respond to Webhook', '={{ { "reply": "You said " + $json.chatInput } }}'),
			],
			main('When chat message received', 'Respond to Webhook'),
			{ chatInput: 'hello' },
		);

		expect(result).toMatchObject({ status: 'success', output: [{ reply: 'You said hello' }] });
	});
});
