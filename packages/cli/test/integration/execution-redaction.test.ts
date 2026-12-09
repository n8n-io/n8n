import {
	createTeamProject,
	linkUserToProject,
	createWorkflow,
	testDb,
	mockInstance,
} from '@n8n/backend-test-utils';
import { WorkflowRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { ExecutionStatusSnapshot } from '@n8n/engine';
import { stringify } from 'flatted';
import type {
	IBinaryKeyData,
	IDataObject,
	INode,
	IRunExecutionData,
	IWorkflowBase,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { createRunExecutionData, NodeApiError, NodeOperationError } from 'n8n-workflow';

import { ConcurrencyControlService } from '@/concurrency/concurrency-control.service';
import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { WaitTracker } from '@/wait-tracker';

import { createExecution } from './shared/db/executions';
import {
	createMember,
	createMemberWithApiKey,
	createOwner,
	createOwnerWithApiKey,
} from './shared/db/users';
import { setupTestServer } from './shared/utils';

mockInstance(WaitTracker);
mockInstance(ConcurrencyControlService, {
	// @ts-expect-error Private property
	isEnabled: false,
});

const testServer = setupTestServer({
	endpointGroups: ['executions', 'workflows', 'publicApi'],
	modules: ['redaction'],
});

let owner: User;
let member: User;
let publicApiOwner: User;
let publicApiMember: User;

beforeEach(async () => {
	await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow']);
	testServer.license.reset();
	testServer.license.enable('feat:dataRedaction');
	owner = await createOwner();
	member = await createMember();
	publicApiOwner = await createOwnerWithApiKey();
	publicApiMember = await createMemberWithApiKey();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SENSITIVE_JSON = { secret: 'sensitive-value', apiKey: 'sk-1234' };

const BINARY_DATA = {
	data: 'base64data',
	mimeType: 'text/plain',
	fileName: 'secret.txt',
};

const STACK_NODE: INode = {
	id: 'node-1',
	name: 'Test Node',
	type: 'n8n-nodes-base.httpRequest',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

type SensitiveItem = { json: IDataObject; binary?: IBinaryKeyData };

function buildRunExecutionData(opts: {
	policy?: 'none' | 'non-manual' | 'all';
	channels?: { production: boolean; manual: boolean };
	mode?: WorkflowExecuteMode;
	/** Item to plant in runData (and, with `withStack`, the executionData subtrees). */
	item?: SensitiveItem;
	/** Also plant the item in executionData.nodeExecutionStack and waitingExecution. */
	withStack?: boolean;
	/** Plant this text in AI Agent metadata and in highlighted data. */
	metadataText?: string;
}): IRunExecutionData {
	const redaction = opts.channels
		? {
				version: 2 as const,
				production: opts.channels.production,
				manual: opts.channels.manual,
			}
		: opts.policy
			? { version: 1 as const, policy: opts.policy }
			: undefined;

	const item: SensitiveItem = opts.item ?? {
		json: { ...SENSITIVE_JSON },
		binary: { file: { ...BINARY_DATA } },
	};

	const runtimeData = redaction
		? {
				version: 1 as const,
				establishedAt: Date.now(),
				source: opts.mode ?? 'trigger',
				redaction,
			}
		: undefined;

	const taskMetadata = opts.metadataText
		? {
				metadata: {
					subNodeExecutionData: {
						actions: [
							{
								nodeName: 'Tool',
								runIndex: 0,
								action: {
									actionType: 'ExecutionNodeAction' as const,
									nodeName: 'Tool',
									input: { query: opts.metadataText },
									type: 'ai_tool' as const,
									id: 'call-1',
									metadata: { itemIndex: 0 },
								},
							},
						],
						metadata: { previousRequests: [opts.metadataText] },
					},
				},
			}
		: {};

	const stackSubtrees = opts.withStack
		? {
				nodeExecutionStack: [
					{ node: STACK_NODE, source: null, data: { main: [[{ ...item }]] }, ...taskMetadata },
				],
				waitingExecution: { 'Test Node': { 0: { main: [[{ ...item }]] } } },
			}
		: undefined;

	return createRunExecutionData({
		resultData: {
			runData: {
				'Test Node': [
					{
						startTime: 0,
						executionIndex: 0,
						executionTime: 0,
						executionStatus: 'success',
						source: [],
						data: { main: [[{ ...item }]] },
						...taskMetadata,
					},
				],
			},
			...(opts.metadataText && { metadata: { chatInput: opts.metadataText } }),
		},
		executionData:
			runtimeData || stackSubtrees
				? { ...(runtimeData && { runtimeData }), ...stackSubtrees }
				: undefined,
	});
}

async function createExecutionWithRedaction(opts: {
	workflow: IWorkflowBase;
	mode?: WorkflowExecuteMode;
	policy?: 'none' | 'non-manual' | 'all';
	channels?: { production: boolean; manual: boolean };
	item?: SensitiveItem;
	withStack?: boolean;
	metadataText?: string;
}) {
	const runData = buildRunExecutionData({
		policy: opts.policy,
		channels: opts.channels,
		mode: opts.mode,
		item: opts.item,
		withStack: opts.withStack,
		metadataText: opts.metadataText,
	});
	return await createExecution(
		{
			data: stringify(runData),
			mode: opts.mode ?? 'trigger',
			...(opts.metadataText && { metadata: [{ key: 'chatInput', value: opts.metadataText }] }),
		},
		opts.workflow,
	);
}

function parseResponseData(responseBody: { data: { data: string } }): IRunExecutionData {
	// The response data field is flatted-stringified
	const { parse } = require('flatted');
	return parse(responseBody.data.data) as IRunExecutionData;
}

function assertRedacted(
	data: IRunExecutionData,
	expectedReason = 'workflow_redaction_policy',
	expectedCanReveal = true,
) {
	const items = data.resultData.runData['Test Node'][0].data!.main[0]!;
	expect(items.length).toBeGreaterThan(0);
	for (const item of items) {
		expect(item.json).toEqual({});
		expect(item.binary).toBeUndefined();
		expect(item.redaction).toEqual({ redacted: true, reason: expectedReason });
	}
	expect(data.redactionInfo).toEqual({
		isRedacted: true,
		reason: expectedReason,
		canReveal: expectedCanReveal,
	});
}

function assertNotRedacted(data: IRunExecutionData) {
	const items = data.resultData.runData['Test Node'][0].data!.main[0]!;
	expect(items.length).toBeGreaterThan(0);
	for (const item of items) {
		expect(item.json).toEqual(expect.objectContaining({ secret: 'sensitive-value' }));
	}
	expect(data.redactionInfo).toBeUndefined();
}

// Asserts the executionData subtrees (nodeExecutionStack, waitingExecution) had
// their item data cleared. Requires the execution to have been built with
// `withStack: true`.
function assertStackRedacted(data: IRunExecutionData) {
	const stackItem = data.executionData!.nodeExecutionStack[0].data.main[0]![0];
	expect(stackItem.json).toEqual({});
	expect(stackItem.binary).toBeUndefined();
	expect(stackItem.redaction).toMatchObject({ redacted: true });

	const waitItem = data.executionData!.waitingExecution['Test Node'][0].main[0]![0];
	expect(waitItem.json).toEqual({});
	expect(waitItem.binary).toBeUndefined();
	expect(waitItem.redaction).toMatchObject({ redacted: true });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GET /executions/:id — Execution Redaction', () => {
	describe('policy-based redaction (no query param)', () => {
		test('policy "none" with trigger mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('policy "none" with manual mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'manual',
				policy: 'none',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('policy "non-manual" with manual mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'manual',
				policy: 'non-manual',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('policy "non-manual" with trigger mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'non-manual',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});

		test('policy "non-manual" with webhook mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'webhook',
				policy: 'non-manual',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});

		test('policy "all" with manual mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'manual',
				policy: 'all',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});

		test('policy "all" with trigger mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});

		test('no runtimeData and no workflow settings — defaults to "none", returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			// No policy passed → no runtimeData.redaction
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('no runtimeData but workflow settings has policy "all" — falls back to settings, returns redacted', async () => {
			const workflow = await createWorkflow({ settings: { redactionPolicy: 'all' } }, owner);
			// No runtimeData.redaction → falls back to workflowData.settings.redactionPolicy
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});
	});

	describe('per-channel (V2) redaction snapshot', () => {
		test('production channel on, trigger mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				channels: { production: true, manual: false },
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});

		test('production channel on, manual mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'manual',
				channels: { production: true, manual: false },
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('both channels on, manual mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'manual',
				channels: { production: true, manual: true },
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});

		test('both channels off, trigger mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				channels: { production: false, manual: false },
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});
	});

	describe('explicit redactExecutionData=true query param', () => {
		test('always redacts even when policy is "none"', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.query({ redactExecutionData: 'true' })
				.expect(200);

			assertRedacted(parseResponseData(response.body), 'user_requested');
		});
	});

	describe('explicit redactExecutionData=false query param (reveal)', () => {
		test('owner can reveal unredacted data', async () => {
			const workflow = await createWorkflow({}, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.query({ redactExecutionData: 'false' })
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('member can reveal data on a workflow in their own personal project', async () => {
			const workflow = await createWorkflow({}, member);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.authAgentFor(member)
				.get(`/executions/${execution.id}`)
				.query({ redactExecutionData: 'false' })
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('project editor without execution:reveal scope gets 403 with structured error', async () => {
			testServer.license.enable('feat:sharing');

			const teamProject = await createTeamProject();
			await linkUserToProject(member, teamProject, 'project:editor');

			const workflow = await createWorkflow({}, teamProject);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.authAgentFor(member)
				.get(`/executions/${execution.id}`)
				.query({ redactExecutionData: 'false' })
				.expect(403);

			expect(response.status).toBe(403);
			expect(response.body.message).toContain('execution:reveal');
		});

		test('project editor without execution:reveal scope can still reveal when policy allows it (policy=none)', async () => {
			testServer.license.enable('feat:sharing');

			const teamProject = await createTeamProject();
			await linkUserToProject(member, teamProject, 'project:editor');

			const workflow = await createWorkflow({}, teamProject);
			// policy='none' means policyAllowsReveal=true — no permission check needed
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none',
			});

			const response = await testServer
				.authAgentFor(member)
				.get(`/executions/${execution.id}`)
				.query({ redactExecutionData: 'false' })
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});
	});

	describe('policy fallback precedence', () => {
		test('runtimeData policy takes precedence over workflowData.settings', async () => {
			// Workflow settings say "all" but runtimeData says "none"
			const workflow = await createWorkflow({ settings: { redactionPolicy: 'all' } }, owner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none', // runtimeData wins
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertNotRedacted(parseResponseData(response.body));
		});

		test('falls back to workflowData.settings when runtimeData is missing', async () => {
			const workflow = await createWorkflow({ settings: { redactionPolicy: 'all' } }, owner);
			// No policy → no runtimeData.redaction → falls back to settings
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
			});

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			assertRedacted(parseResponseData(response.body));
		});
	});

	describe('error redaction through DB round-trip', () => {
		const mockNode: INode = {
			id: 'node-1',
			name: 'Test Node',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};

		test('task-level NodeApiError is redacted after DB round-trip', async () => {
			const workflow = await createWorkflow({}, owner);
			const error = new NodeApiError(mockNode, { message: 'Bad Gateway' }, { httpCode: '502' });
			const runData = buildRunExecutionData({ policy: 'all', mode: 'trigger' });
			runData.resultData.runData['Test Node'][0].error = error;

			const execution = await createExecution(
				{ data: stringify(runData), mode: 'trigger' },
				workflow,
			);

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			const data = parseResponseData(response.body);
			const taskData = data.resultData.runData['Test Node'][0];
			expect(taskData.error).toBeUndefined();
			expect(taskData.redactedError).toEqual({ type: 'NodeApiError', httpCode: null });
		});

		test('workflow-level NodeOperationError is redacted after DB round-trip', async () => {
			const workflow = await createWorkflow({}, owner);
			const error = new NodeOperationError(mockNode, 'Workflow operation failed');
			const runData = buildRunExecutionData({ policy: 'all', mode: 'trigger' });
			runData.resultData.error = error;

			const execution = await createExecution(
				{ data: stringify(runData), mode: 'trigger' },
				workflow,
			);

			const response = await testServer
				.authAgentFor(owner)
				.get(`/executions/${execution.id}`)
				.expect(200);

			const data = parseResponseData(response.body);
			expect(data.resultData.error).toBeUndefined();
			expect(data.resultData.redactedError).toEqual({ type: 'NodeOperationError' });
			expect(data.resultData.redactedError).not.toHaveProperty('httpCode');
		});
	});
});

// ---------------------------------------------------------------------------
// GET /workflows/:workflowId/executions/last-successful — Execution Redaction
// ---------------------------------------------------------------------------

describe('GET /executions/:id/status — Execution Redaction', () => {
	const V2_EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';
	const getExecutionStatus = vi.fn();

	beforeAll(() => {
		Container.get(EngineDataPlaneProxyService).registerProvider({
			startExecution: vi.fn(),
			getExecution: vi.fn(),
			getExecutionStatus,
			searchExecutions: vi.fn().mockResolvedValue({ items: [], nextCursor: null, total: 0 }),
			findLatestExecution: vi.fn(),
			cancelExecution: vi.fn(),
			locateResume: vi.fn(),
			resolveStep: vi.fn(),
			readApprovalCallback: vi.fn(),
		});
	});

	/**
	 * The status of a run in which one node ended and the caller asked for its
	 * data. The answer holds the run of that node only as part of the run data.
	 */
	const statusWithData = (
		workflowId: string,
		policy: 'none' | 'non-manual' | 'all',
		hostMode: 'manual' | 'trigger',
	): ExecutionStatusSnapshot => ({
		id: V2_EXECUTION_ID,
		workflowId,
		status: 'running',
		mode: hostMode === 'manual' ? 'manual' : 'production',
		hostMode,
		parent: null,
		createdAt: '2026-08-25T10:00:00.000Z',
		finishedAt: null,
		steps: [
			{
				id: 'step-1',
				nodeId: 'trigger-id',
				iteration: 0,
				status: 'completed',
				createdAt: '2026-08-25T10:00:00.000Z',
				updatedAt: '2026-08-25T10:00:00.250Z',
			},
			{
				id: 'step-2',
				nodeId: STACK_NODE.id,
				iteration: 0,
				status: 'completed',
				createdAt: '2026-08-25T10:00:01.000Z',
				updatedAt: '2026-08-25T10:00:02.000Z',
			},
		],
		subExecutions: [],
		results: {
			workflow: {
				id: workflowId,
				name: 'As it ran',
				nodes: [
					{
						id: STACK_NODE.id,
						name: STACK_NODE.name,
						type: STACK_NODE.type,
						typeVersion: STACK_NODE.typeVersion,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				settings: { redactionPolicy: policy },
			},
			steps: [
				{
					id: 'step-2',
					outputs: [[{ json: { ...SENSITIVE_JSON }, binary: { file: { ...BINARY_DATA } } }]],
					outputSources: null,
					error: null,
				},
			],
		},
	});

	const getStatus = async (user: User) =>
		await testServer
			.authAgentFor(user)
			.get(`/executions/${V2_EXECUTION_ID}/status`)
			.query({ dataFor: STACK_NODE.id })
			.expect(200);

	test.each([
		['all', 'manual'],
		['all', 'trigger'],
		['non-manual', 'trigger'],
	] as const)(
		'policy "%s" with %s mode — returns the data of the node redacted',
		async (policy, mode) => {
			const workflow = await createWorkflow({}, owner);
			getExecutionStatus.mockResolvedValue(statusWithData(workflow.id, policy, mode));

			const response = await getStatus(owner);

			expect(response.body.data.runDataByNodeId[STACK_NODE.id]).toEqual([
				expect.objectContaining({
					executionStatus: 'success',
					data: {
						main: [
							[{ json: {}, redaction: { redacted: true, reason: 'workflow_redaction_policy' } }],
						],
					},
				}),
			]);
			expect(JSON.stringify(response.body)).not.toContain('sensitive-value');
			expect(JSON.stringify(response.body)).not.toContain('base64data');
		},
	);

	test.each([
		['none', 'trigger'],
		['non-manual', 'manual'],
	] as const)(
		'policy "%s" with %s mode — returns the data of the node unredacted',
		async (policy, mode) => {
			const workflow = await createWorkflow({}, owner);
			getExecutionStatus.mockResolvedValue(statusWithData(workflow.id, policy, mode));

			const response = await getStatus(owner);

			expect(response.body.data.runDataByNodeId[STACK_NODE.id][0].data).toEqual({
				main: [[{ json: SENSITIVE_JSON, binary: { file: BINARY_DATA } }]],
			});
		},
	);
});

describe('GET /workflows/:workflowId/executions/last-successful — Execution Redaction', () => {
	describe('policy-based redaction (no query param)', () => {
		test('policy "none" with trigger mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			await createExecutionWithRedaction({ workflow, mode: 'trigger', policy: 'none' });

			const response = await testServer
				.authAgentFor(owner)
				.get(`/workflows/${workflow.id}/executions/last-successful`)
				.expect(200);

			assertNotRedacted(response.body.data.data as IRunExecutionData);
		});

		test('policy "non-manual" with trigger mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			await createExecutionWithRedaction({ workflow, mode: 'trigger', policy: 'non-manual' });

			const response = await testServer
				.authAgentFor(owner)
				.get(`/workflows/${workflow.id}/executions/last-successful`)
				.expect(200);

			assertRedacted(response.body.data.data as IRunExecutionData);
		});

		test('policy "non-manual" with manual mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, owner);
			await createExecutionWithRedaction({ workflow, mode: 'manual', policy: 'non-manual' });

			const response = await testServer
				.authAgentFor(owner)
				.get(`/workflows/${workflow.id}/executions/last-successful`)
				.expect(200);

			assertNotRedacted(response.body.data.data as IRunExecutionData);
		});

		test('policy "all" with trigger mode — returns redacted', async () => {
			const workflow = await createWorkflow({}, owner);
			await createExecutionWithRedaction({ workflow, mode: 'trigger', policy: 'all' });

			const response = await testServer
				.authAgentFor(owner)
				.get(`/workflows/${workflow.id}/executions/last-successful`)
				.expect(200);

			assertRedacted(response.body.data.data as IRunExecutionData);
		});
	});

	describe('explicit redactExecutionData=true query param', () => {
		test('always redacts even when policy is "none"', async () => {
			const workflow = await createWorkflow({}, owner);
			await createExecutionWithRedaction({ workflow, mode: 'trigger', policy: 'none' });

			const response = await testServer
				.authAgentFor(owner)
				.get(`/workflows/${workflow.id}/executions/last-successful`)
				.query({ redactExecutionData: 'true' })
				.expect(200);

			assertRedacted(response.body.data.data as IRunExecutionData, 'user_requested');
		});
	});

	describe('explicit redactExecutionData=false query param (reveal)', () => {
		test('owner can reveal unredacted data when policy is "all"', async () => {
			const workflow = await createWorkflow({}, owner);
			await createExecutionWithRedaction({ workflow, mode: 'trigger', policy: 'all' });

			const response = await testServer
				.authAgentFor(owner)
				.get(`/workflows/${workflow.id}/executions/last-successful`)
				.query({ redactExecutionData: 'false' })
				.expect(200);

			assertNotRedacted(response.body.data.data as IRunExecutionData);
		});
	});

	test('returns null when no successful execution exists', async () => {
		const workflow = await createWorkflow({}, owner);

		const response = await testServer
			.authAgentFor(owner)
			.get(`/workflows/${workflow.id}/executions/last-successful`)
			.expect(200);

		expect(response.body.data).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// GET /api/v1/executions/:id — Execution Redaction
// ---------------------------------------------------------------------------

describe('GET /api/v1/executions/:id — Execution Redaction', () => {
	describe('policy-based redaction (includeData=true)', () => {
		test('policy "none" with trigger mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, publicApiMember);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get(`/executions/${execution.id}?includeData=true`)
				.expect(200);

			assertNotRedacted(response.body.data as IRunExecutionData);
		});

		test('policy "non-manual" with trigger mode — redacts for member on own personal project workflow (canReveal=true)', async () => {
			const workflow = await createWorkflow({}, publicApiMember);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'non-manual',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get(`/executions/${execution.id}?includeData=true`)
				.expect(200);

			assertRedacted(response.body.data as IRunExecutionData, 'workflow_redaction_policy', true);
		});

		test('policy "non-manual" with trigger mode — redacts for owner (canReveal=true)', async () => {
			const workflow = await createWorkflow({}, publicApiOwner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'non-manual',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiOwner)
				.get(`/executions/${execution.id}?includeData=true`)
				.expect(200);

			assertRedacted(response.body.data as IRunExecutionData, 'workflow_redaction_policy', true);
		});

		test('policy "non-manual" with manual mode — returns unredacted', async () => {
			const workflow = await createWorkflow({}, publicApiMember);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'manual',
				policy: 'non-manual',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get(`/executions/${execution.id}?includeData=true`)
				.expect(200);

			assertNotRedacted(response.body.data as IRunExecutionData);
		});

		test('policy "all" with trigger mode — redacts for member on own personal project workflow (canReveal=true)', async () => {
			const workflow = await createWorkflow({}, publicApiMember);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get(`/executions/${execution.id}?includeData=true`)
				.expect(200);

			assertRedacted(response.body.data as IRunExecutionData, 'workflow_redaction_policy', true);
		});

		test('includeData=false — returns execution without data field', async () => {
			const workflow = await createWorkflow({}, publicApiMember);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get(`/executions/${execution.id}`)
				.expect(200);

			expect(response.body.data).toBeUndefined();
		});
	});

	describe('explicit redactExecutionData=true query param', () => {
		test('always redacts even when policy is "none"', async () => {
			const workflow = await createWorkflow({}, publicApiOwner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiOwner)
				.get(`/executions/${execution.id}?includeData=true&redactExecutionData=true`)
				.expect(200);

			assertRedacted(response.body.data as IRunExecutionData, 'user_requested');
		});
	});

	describe('explicit redactExecutionData=false query param (reveal)', () => {
		test('owner can reveal unredacted data', async () => {
			const workflow = await createWorkflow({}, publicApiOwner);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiOwner)
				.get(`/executions/${execution.id}?includeData=true&redactExecutionData=false`)
				.expect(200);

			assertNotRedacted(response.body.data as IRunExecutionData);
		});

		test('member without execution:reveal scope gets 403', async () => {
			testServer.license.enable('feat:sharing');

			const teamProject = await createTeamProject();
			await linkUserToProject(publicApiMember, teamProject, 'project:editor');

			const workflow = await createWorkflow({}, teamProject);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get(`/executions/${execution.id}?includeData=true&redactExecutionData=false`)
				.expect(403);

			expect(response.status).toBe(403);
			expect(response.body.message).toContain('execution:reveal');
		});

		test('member without execution:reveal scope can still reveal when policy allows it (policy=none)', async () => {
			testServer.license.enable('feat:sharing');

			const teamProject = await createTeamProject();
			await linkUserToProject(publicApiMember, teamProject, 'project:editor');

			const workflow = await createWorkflow({}, teamProject);
			const execution = await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get(`/executions/${execution.id}?includeData=true&redactExecutionData=false`)
				.expect(200);

			assertNotRedacted(response.body.data as IRunExecutionData);
		});
	});
});

// ---------------------------------------------------------------------------
// GET /api/v1/executions — Execution Redaction
// ---------------------------------------------------------------------------

describe('GET /api/v1/executions — Execution Redaction', () => {
	test('policy "non-manual" with trigger mode — redacts all executions in list', async () => {
		const workflow = await createWorkflow({}, publicApiMember);
		await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'non-manual',
		});

		const response = await testServer
			.publicApiAgentFor(publicApiMember)
			.get('/executions?includeData=true')
			.expect(200);

		expect(response.body.data).toHaveLength(1);
		assertRedacted(
			response.body.data[0].data as IRunExecutionData,
			'workflow_redaction_policy',
			true,
		);
	});

	test('policy "none" — list returns unredacted when includeData=true', async () => {
		const workflow = await createWorkflow({}, publicApiMember);
		await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'none',
		});

		const response = await testServer
			.publicApiAgentFor(publicApiMember)
			.get('/executions?includeData=true')
			.expect(200);

		expect(response.body.data).toHaveLength(1);
		assertNotRedacted(response.body.data[0].data as IRunExecutionData);
	});

	test('includeData=false — returns executions without data field', async () => {
		const workflow = await createWorkflow({}, publicApiMember);
		await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
		});

		const response = await testServer
			.publicApiAgentFor(publicApiMember)
			.get('/executions')
			.expect(200);

		expect(response.body.data).toHaveLength(1);
		expect(response.body.data[0].data).toBeUndefined();
	});

	test('batch: multiple executions across multiple workflows — each redacted independently', async () => {
		const workflow1 = await createWorkflow({}, publicApiMember);
		const workflow2 = await createWorkflow({}, publicApiMember);

		// workflow1: policy "non-manual", trigger → should be redacted
		await createExecutionWithRedaction({
			workflow: workflow1,
			mode: 'trigger',
			policy: 'non-manual',
		});
		// workflow1: policy "non-manual", manual → should NOT be redacted
		await createExecutionWithRedaction({
			workflow: workflow1,
			mode: 'manual',
			policy: 'non-manual',
		});
		// workflow2: policy "none", trigger → should NOT be redacted
		await createExecutionWithRedaction({ workflow: workflow2, mode: 'trigger', policy: 'none' });
		// workflow2: policy "all", webhook → should be redacted
		await createExecutionWithRedaction({ workflow: workflow2, mode: 'webhook', policy: 'all' });

		const response = await testServer
			.publicApiAgentFor(publicApiMember)
			.get('/executions?includeData=true')
			.expect(200);

		expect(response.body.data).toHaveLength(4);

		const results = response.body.data as Array<{
			workflowId: string;
			mode: string;
			data: IRunExecutionData;
		}>;

		const wf1Trigger = results.find((e) => e.workflowId === workflow1.id && e.mode === 'trigger');
		const wf1Manual = results.find((e) => e.workflowId === workflow1.id && e.mode === 'manual');
		const wf2Trigger = results.find((e) => e.workflowId === workflow2.id && e.mode === 'trigger');
		const wf2Webhook = results.find((e) => e.workflowId === workflow2.id && e.mode === 'webhook');

		assertRedacted(wf1Trigger!.data, 'workflow_redaction_policy', true);
		assertNotRedacted(wf1Manual!.data);
		assertNotRedacted(wf2Trigger!.data);
		assertRedacted(wf2Webhook!.data, 'workflow_redaction_policy', true);
	});

	describe('explicit redactExecutionData=true query param', () => {
		test('always redacts even when policy is "none"', async () => {
			const workflow = await createWorkflow({}, publicApiOwner);
			await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'none',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiOwner)
				.get('/executions?includeData=true&redactExecutionData=true')
				.expect(200);

			expect(response.body.data).toHaveLength(1);
			assertRedacted(response.body.data[0].data as IRunExecutionData, 'user_requested');
		});
	});

	describe('explicit redactExecutionData=false query param (reveal)', () => {
		test('owner can reveal unredacted data in list', async () => {
			const workflow = await createWorkflow({}, publicApiOwner);
			await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiOwner)
				.get('/executions?includeData=true&redactExecutionData=false')
				.expect(200);

			expect(response.body.data).toHaveLength(1);
			assertNotRedacted(response.body.data[0].data as IRunExecutionData);
		});

		test('member without execution:reveal scope gets 403 in list', async () => {
			testServer.license.enable('feat:sharing');

			const teamProject = await createTeamProject();
			await linkUserToProject(publicApiMember, teamProject, 'project:editor');

			const workflow = await createWorkflow({}, teamProject);
			await createExecutionWithRedaction({
				workflow,
				mode: 'trigger',
				policy: 'all',
			});

			const response = await testServer
				.publicApiAgentFor(publicApiMember)
				.get('/executions?includeData=true&redactExecutionData=false')
				.expect(403);

			expect(response.status).toBe(403);
			expect(response.body.message).toContain('execution:reveal');
		});
	});
});

// ---------------------------------------------------------------------------
// executionData subtrees (nodeExecutionStack / waitingExecution) redaction
// ---------------------------------------------------------------------------

describe('executionData subtrees — redaction through DB round-trip', () => {
	test('REST GET /executions/:id — stack and waiting items are redacted', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
			withStack: true,
		});

		const response = await testServer
			.authAgentFor(owner)
			.get(`/executions/${execution.id}`)
			.expect(200);

		const data = parseResponseData(response.body);
		assertRedacted(data);
		assertStackRedacted(data);
	});

	test('Public API GET /api/v1/executions/:id — stack and waiting items are redacted', async () => {
		const workflow = await createWorkflow({}, publicApiMember);
		const execution = await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
			withStack: true,
		});

		const response = await testServer
			.publicApiAgentFor(publicApiMember)
			.get(`/executions/${execution.id}?includeData=true`)
			.expect(200);

		const data = response.body.data as IRunExecutionData;
		assertRedacted(data, 'workflow_redaction_policy', true);
		assertStackRedacted(data);
	});
});

// ---------------------------------------------------------------------------
// Canary: a sensitive item value planted in every item-bearing subtree must
// not appear anywhere in a redacted response, on any surface that serves data.
// ---------------------------------------------------------------------------

describe('sensitive item values are not exposed across surfaces', () => {
	const SENTINEL_JSON = 'IAM950-SENTINEL-JSON-8f3a2b';
	const SENTINEL_BINARY = 'IAM950-SENTINEL-BINARY-8f3a2b';
	// Planted in AI Agent metadata, resultData.metadata and customData.
	const SENTINEL_METADATA = 'SENTINEL-METADATA-8f3a2b';

	const item: SensitiveItem = {
		json: { deep: SENTINEL_JSON },
		binary: { file: { mimeType: 'text/plain', fileName: 'x.txt', data: SENTINEL_BINARY } },
	};

	// Search the whole serialized response — surface-agnostic, so it catches the
	// value regardless of which subtree (runData, stack, waiting) or encoding
	// (flatted string vs. nested object) it hides in.
	const exposesSentinel = (body: unknown): boolean => {
		const serialized = JSON.stringify(body);
		return (
			serialized.includes(SENTINEL_JSON) ||
			serialized.includes(SENTINEL_BINARY) ||
			serialized.includes(SENTINEL_METADATA)
		);
	};

	test('REST GET /executions/:id', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
			item,
			withStack: true,
			metadataText: SENTINEL_METADATA,
		});

		const response = await testServer
			.authAgentFor(owner)
			.get(`/executions/${execution.id}`)
			.expect(200);

		expect(exposesSentinel(response.body)).toBe(false);
	});

	test('REST GET /workflows/:workflowId/executions/last-successful', async () => {
		const workflow = await createWorkflow({}, owner);
		await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
			item,
			withStack: true,
			metadataText: SENTINEL_METADATA,
		});

		const response = await testServer
			.authAgentFor(owner)
			.get(`/workflows/${workflow.id}/executions/last-successful`)
			.expect(200);

		expect(exposesSentinel(response.body)).toBe(false);
	});

	test('Public API GET /api/v1/executions/:id', async () => {
		const workflow = await createWorkflow({}, publicApiOwner);
		const execution = await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
			item,
			withStack: true,
			metadataText: SENTINEL_METADATA,
		});

		const response = await testServer
			.publicApiAgentFor(publicApiOwner)
			.get(`/executions/${execution.id}?includeData=true`)
			.expect(200);

		expect(exposesSentinel(response.body)).toBe(false);
	});

	test('Public API GET /api/v1/executions', async () => {
		const workflow = await createWorkflow({}, publicApiOwner);
		await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
			item,
			withStack: true,
			metadataText: SENTINEL_METADATA,
		});

		const response = await testServer
			.publicApiAgentFor(publicApiOwner)
			.get('/executions?includeData=true')
			.expect(200);

		expect(exposesSentinel(response.body)).toBe(false);
	});

	// Guards against a vacuously-green canary: on the reveal path the value must
	// still be observable, proving the search would catch a real exposure.
	test('control: revealed (unredacted) response does expose the sentinel', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createExecutionWithRedaction({
			workflow,
			mode: 'trigger',
			policy: 'all',
			item,
			withStack: true,
			metadataText: SENTINEL_METADATA,
		});

		const response = await testServer
			.authAgentFor(owner)
			.get(`/executions/${execution.id}`)
			.query({ redactExecutionData: 'false' })
			.expect(200);

		expect(exposesSentinel(response.body)).toBe(true);
		expect(response.body.data.customData).toEqual({ chatInput: SENTINEL_METADATA });
	});
});

describe('oversized execution — highlighted data', () => {
	// Above the default display limit, so the read skips the run data and its runtime snapshot.
	const OVERSIZED_BYTES = 200 * 1024 * 1024;

	const createOversizedExecution = async (workflow: IWorkflowBase) =>
		await createExecution(
			{
				data: stringify(createRunExecutionData()),
				mode: 'trigger',
				jsonSizeBytes: OVERSIZED_BYTES,
				metadata: [{ key: 'chatInput', value: 'hello' }],
			},
			workflow,
		);

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('clears customData when the instance floor redacts production executions', async () => {
		vi.spyOn(Container.get(InstanceRedactionEnforcementService), 'get').mockResolvedValue(
			'production',
		);
		const workflow = await createWorkflow({}, owner);
		const execution = await createOversizedExecution(workflow);

		const response = await testServer
			.authAgentFor(owner)
			.get(`/executions/${execution.id}`)
			.expect(200);

		expect(response.body.data.dataTooLargeToDisplay).toBe(true);
		expect(response.body.data.customData).toEqual({});
	});

	test('clears customData in the public API when the current workflow settings redact', async () => {
		const workflow = await createWorkflow({}, publicApiOwner);
		const execution = await createOversizedExecution(workflow);
		await Container.get(WorkflowRepository).update(workflow.id, {
			settings: { redactionPolicy: 'all' },
		});

		const response = await testServer
			.publicApiAgentFor(publicApiOwner)
			.get(`/executions/${execution.id}?includeData=true`)
			.expect(200);

		expect(response.body.dataTooLargeToDisplay).toBe(true);
		expect(response.body.customData).toEqual({});
	});

	test('control: returns customData when no setting redacts the execution', async () => {
		const workflow = await createWorkflow({}, owner);
		const execution = await createOversizedExecution(workflow);

		const response = await testServer
			.authAgentFor(owner)
			.get(`/executions/${execution.id}`)
			.expect(200);

		expect(response.body.data.dataTooLargeToDisplay).toBe(true);
		expect(response.body.data.customData).toEqual({ chatInput: 'hello' });
	});
});
