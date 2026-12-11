import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { ProjectRepository, User, WorkflowEntity } from '@n8n/db';
import { registerNodeVersions } from '@n8n/workflow-sdk';
import type { INode, INodeType, INodeTypeDescription } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { McpPostSaveMetricsService } from '../mcp-post-save-metrics.service';
import { createCreateWorkflowFromCodeTool } from '../tools/workflow-builder/create-workflow-from-code.tool';
import { createValidateWorkflowCodeTool } from '../tools/workflow-builder/validate-workflow-code.tool';

import { CredentialsService } from '@/credentials/credentials.service';
import { NodeTypes } from '@/node-types';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import { TelemetryProxy, UrlService } from '@n8n/backend-services';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

// `@n8n/ai-workflow-builder` is NOT mocked here: these tests run the real
// ParseValidateHandler, so they cover the compact call form end to end.
// The tool tests next to this file mock the handler.

vi.mock('../tools/workflow-builder/credentials-auto-assign', () => ({
	autoPopulateNodeCredentials: vi
		.fn()
		.mockResolvedValue({ assignments: [], skippedHttpNodes: [], outcomes: [] }),
	stripNullCredentialStubs: vi.fn(),
	trackAutoassignOutcomes: vi.fn(),
}));

// The compact call form: short node types, no versions, parameter shorthands.
const COMPACT_CODE = `
const start = trigger('manualTrigger', 'Start');
const addField = node('set', 'Add Field', { assignments: [{ name: 'a', value: 1 }] });
const check = ifElse('Check', {
	conditions: [
		{ leftValue: expr('{{ $json.a }}'), operator: { type: 'number', operation: 'gt' }, rightValue: 0 },
	],
});
const keepItem = node('set', 'Keep Item', { includeOtherFields: true, assignments: [{ name: 'kept', value: true }] });

export default workflow('Compact Workflow')
	.add(start)
	.to(addField)
	.to(check.onTrue(keepItem));
`;

const EXPECTED_NODES = [
	{ name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1 },
	{
		name: 'Add Field',
		type: 'n8n-nodes-base.set',
		typeVersion: 3.4,
		parameters: {
			assignments: { assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }] },
		},
	},
	{
		name: 'Check',
		type: 'n8n-nodes-base.if',
		typeVersion: 2.3,
		parameters: {
			conditions: {
				options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
				conditions: [
					{
						leftValue: '={{ $json.a }}',
						operator: { type: 'number', operation: 'gt' },
						rightValue: 0,
					},
				],
				combinator: 'and',
			},
		},
	},
	{
		name: 'Keep Item',
		type: 'n8n-nodes-base.set',
		typeVersion: 3.4,
		parameters: {
			includeOtherFields: true,
			assignments: {
				assignments: [{ id: 'kept', name: 'kept', value: true, type: 'boolean' }],
			},
		},
	},
];

const nodeType = (name: string, description: Partial<INodeTypeDescription> = {}): INodeType => ({
	description: {
		name,
		displayName: name,
		description: '',
		version: 1,
		defaults: { name },
		group: ['transform'],
		inputs: ['main'],
		outputs: ['main'],
		properties: [],
		...description,
	},
});

const NODE_TYPES: Record<string, INodeType> = {
	'n8n-nodes-base.manualTrigger': nodeType('n8n-nodes-base.manualTrigger', {
		group: ['trigger'],
		inputs: [],
	}),
	'n8n-nodes-base.set': nodeType('n8n-nodes-base.set', { version: [3, 3.3, 3.4] }),
	'n8n-nodes-base.if': nodeType('n8n-nodes-base.if', {
		version: [2, 2.2, 2.3],
		outputs: ['main', 'main'],
	}),
	// Not in the registered versions: only the node types provider knows it.
	// Version 3 is opt-in, so the default version is not the latest one.
	'n8n-nodes-base.filter': nodeType('n8n-nodes-base.filter', {
		version: [2, 2.1, 2.2, 3],
		defaultVersion: 2.2,
	}),
};

const PROVIDER_VERSION_CODE = `
const start = trigger('manualTrigger', 'Start');
const onlyLarge = node('filter', 'Only Large', {
	conditions: [
		{ leftValue: expr('{{ $json.a }}'), operator: { type: 'number', operation: 'gt' }, rightValue: 10 },
	],
});

export default workflow('Provider Versions').add(start).to(onlyLarge);
`;

/** Parse the first text content item from a tool result */
const parseResult = (result: { content: { type: string; text?: string }[] }) =>
	JSON.parse((result.content[0] as { type: 'text'; text: string }).text) as Record<string, unknown>;

describe('compact workflow code through the MCP tools', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let telemetry: TelemetryProxy;
	let nodeTypes: ReturnType<typeof mockInstance<NodeTypes>>;

	beforeAll(() => {
		// The code has no versions, so the SDK needs a version source. In n8n the
		// generated node definitions are that source. Each test file runs in its
		// own process, so these versions do not reach other files.
		registerNodeVersions({
			'n8n-nodes-base.manualTrigger': 1,
			'n8n-nodes-base.set': 3.4,
			'n8n-nodes-base.if': 2.3,
		});
	});

	beforeEach(() => {
		vi.clearAllMocks();

		telemetry = mockInstance(TelemetryProxy, { track: vi.fn() });
		nodeTypes = mockInstance(NodeTypes);
		nodeTypes.getByNameAndVersion.mockImplementation((type: string) => NODE_TYPES[type]);
	});

	describe('validate_workflow', () => {
		const validate = async (code: string) =>
			await createValidateWorkflowCodeTool(user, telemetry, nodeTypes).handler(
				{ code },
				{} as never,
			);

		test('accepts compact code without versions', async () => {
			const result = await validate(COMPACT_CODE);

			expect(result.isError).toBeUndefined();
			expect(parseResult(result)).toEqual({ valid: true, nodeCount: 4 });
		});

		test('accepts compact code that still has the SDK import', async () => {
			const result = await validate(
				`import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';\n${COMPACT_CODE}`,
			);

			expect(parseResult(result)).toEqual({ valid: true, nodeCount: 4 });
		});

		test('accepts the object form next to the compact form', async () => {
			const result = await validate(`
				const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
				const addField = node('set', 'Add Field', { assignments: [{ name: 'a', value: 1 }] });
				export default workflow('mixed', 'Mixed Forms').add(start).to(addField);
			`);

			expect(parseResult(result)).toEqual({ valid: true, nodeCount: 2 });
		});

		test('takes the default version of an unregistered node type from the node types', async () => {
			const result = await validate(PROVIDER_VERSION_CODE);

			expect(result.isError).toBeUndefined();
			expect(parseResult(result)).toEqual({ valid: true, nodeCount: 2 });
		});

		test('reports a node type that has no known version', async () => {
			const result = await validate(`
				const start = trigger('manualTrigger', 'Start');
				const unknown = node('n8n-nodes-custom.notRegistered', 'Unknown');
				export default workflow('Unknown Version').add(start).to(unknown);
			`);

			expect(result.isError).toBe(true);
			const response = parseResult(result);
			expect(response.valid).toBe(false);
			// The SDK message can say "latest version" or "default version".
			expect((response.errors as string[])[0]).toMatch(
				/cannot find the (latest|default) version of node type 'n8n-nodes-custom\.notRegistered'/,
			);
		});
	});

	describe('create_workflow_from_code', () => {
		let createWorkflowMock: Mock;

		const createTool = () =>
			createCreateWorkflowFromCodeTool(
				user,
				mockInstance(WorkflowCreationService, { createWorkflow: createWorkflowMock }),
				mockInstance(WorkflowFinderService, {
					findWorkflowForUser: vi.fn().mockResolvedValue(null),
				}),
				mockInstance(UrlService, {
					getInstanceBaseUrl: vi.fn().mockReturnValue('https://n8n.example.com'),
				}),
				telemetry,
				nodeTypes,
				mockInstance(CredentialsService, {
					getCredentialsAUserCanUseInAWorkflow: vi.fn().mockResolvedValue([]),
				}),
				mockInstance(ProjectRepository, {
					getPersonalProjectForUserOrFail: vi
						.fn()
						.mockResolvedValue({ id: 'personal-project-1', name: 'Personal', type: 'personal' }),
				}),
				{ getManyAndCount: vi.fn().mockResolvedValue({ data: [], count: 0 }) } as never,
				mock<AiGatewayService>(),
				{},
				mockInstance(Logger, { error: vi.fn(), warn: vi.fn() }),
				mockInstance(McpPostSaveMetricsService, { incrementPostSaveFailure: vi.fn() }),
			);

		const create = async (code: string) =>
			await createTool().handler(
				{
					code,
					skillsUsed: undefined,
					name: undefined as unknown as string,
					description: undefined as unknown as string,
					versionName: undefined as unknown as string,
					versionDescription: undefined as unknown as string,
					projectId: undefined as unknown as string,
					folderId: undefined as unknown as string,
				},
				{} as never,
			);

		beforeEach(() => {
			createWorkflowMock = vi
				.fn()
				.mockImplementation(async (_user, workflow) =>
					Object.assign(new WorkflowEntity(), { ...workflow, id: 'wf-saved-1' }),
				);
		});

		test('saves compact code without a validate call first', async () => {
			const result = await create(COMPACT_CODE);

			expect(result.isError).toBeUndefined();
			expect(parseResult(result)).toEqual(
				expect.objectContaining({
					workflowId: 'wf-saved-1',
					name: 'Compact Workflow',
					nodeCount: 4,
				}),
			);
			expect(parseResult(result)).not.toHaveProperty('warnings');
		});

		test('saves full node ids, the registered versions and the expanded parameters', async () => {
			await create(COMPACT_CODE);

			const saved = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
			expect(saved.name).toBe('Compact Workflow');
			expect(
				saved.nodes.map(({ name, type, typeVersion, parameters }: INode) => ({
					name,
					type,
					typeVersion,
					...(Object.keys(parameters ?? {}).length > 0 ? { parameters } : {}),
				})),
			).toEqual(EXPECTED_NODES);
			expect(saved.connections).toEqual({
				Start: { main: [[{ node: 'Add Field', type: 'main', index: 0 }]] },
				'Add Field': { main: [[{ node: 'Check', type: 'main', index: 0 }]] },
				Check: { main: [[{ node: 'Keep Item', type: 'main', index: 0 }]] },
			});
		});

		test('saves the default version that the node types have for an unregistered node type', async () => {
			const result = await create(PROVIDER_VERSION_CODE);

			expect(result.isError).toBeUndefined();
			const saved = createWorkflowMock.mock.calls[0][1] as WorkflowEntity;
			const filterNode = saved.nodes.find((node) => node.name === 'Only Large');
			expect(filterNode).toEqual(
				expect.objectContaining({ type: 'n8n-nodes-base.filter', typeVersion: 2.2 }),
			);
			// The filter version in `options` follows the node version.
			expect(filterNode?.parameters.conditions).toEqual(
				expect.objectContaining({
					options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
					combinator: 'and',
				}),
			);
		});

		test('does not save code with a node type that has no known version', async () => {
			const result = await create(`
				const start = trigger('manualTrigger', 'Start');
				const unknown = node('n8n-nodes-custom.notRegistered', 'Unknown');
				export default workflow('Unknown Version').add(start).to(unknown);
			`);

			expect(result.isError).toBe(true);
			expect(parseResult(result).error).toMatch(
				/cannot find the (latest|default) version of node type 'n8n-nodes-custom\.notRegistered'/,
			);
			expect(createWorkflowMock).not.toHaveBeenCalled();
		});
	});
});
