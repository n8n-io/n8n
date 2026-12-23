// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import type { EventService, NodeTypesProxy } from '@n8n/backend-services';
// EOF Experiment cleanup
// Mock the barrel import so these adapter tests only exercise local formatting helpers.
vi.mock('@n8n/instance-ai', async () => {
	const {
		AppNamespaceTakenError,
		WorkflowSaveConflictError,
		WorkflowNotFoundError,
		WorkflowEditorLockedError,
		FolderResolutionError,
		formatRedactedError,
	} = await import('@n8n/instance-ai/errors');
	// The real host resolver, so credential type search agrees with the build check.
	const { buildCredentialHostIndex, deriveCredentialHosts, resolveCredentialByUrl } =
		await vi.importActual<typeof import('@n8n/instance-ai')>('@n8n/instance-ai');
	return {
		AppNamespaceTakenError,
		WorkflowSaveConflictError,
		WorkflowNotFoundError,
		WorkflowEditorLockedError,
		FolderResolutionError,
		formatRedactedError,
		resolveSampleFileMarkers: (item: unknown) => ({ json: item }),
		wrapUntrustedData(content: string, source: string, label?: string): string {
			const esc = (s: string) =>
				s
					.replace(/&/g, '&amp;')
					.replace(/"/g, '&quot;')
					.replace(/</g, '&lt;')
					.replace(/>/g, '&gt;');
			const safeLabel = label ? ` label="${esc(label)}"` : '';
			const safeContent = content.replace(/<\/untrusted_data/gi, '&lt;/untrusted_data');
			return `<untrusted_data source="${esc(source)}"${safeLabel}>\n${safeContent}\n</untrusted_data>`;
		},
		buildCredentialHostIndex,
		deriveCredentialHosts,
		resolveCredentialByUrl,
	};
});

import type { Mock, Mocked, MockInstance } from 'vitest';

vi.mock('@n8n/ai-utilities', () => ({
	braveSearch: vi.fn(),
	searxngSearch: vi.fn(),
}));
vi.mock('@/utils/ai-proxy-fetch', () => ({
	createAiProxyFetch: vi.fn(() => vi.fn()),
	createWebSearchFetch: vi.fn(() => vi.fn()),
}));

import { TOOL_EXECUTOR_NODE_NAME } from '@n8n/constants';
import { Container } from '@n8n/di';
import { generateWorkflowCode, parseWorkflowCode } from '@n8n/workflow-sdk';
import { mock } from 'vitest-mock-extended';
import { Expression, NodeConnectionTypes } from 'n8n-workflow';
import type {
	ExecutionError,
	IConnections,
	IDataObject,
	INode,
	INodeParameters,
	INodeTypeDescription,
	IPinData,
	IRunExecutionData,
	ITaskData,
} from 'n8n-workflow';
import {
	AI_GATEWAY_MANAGED_TAG,
	CONFIG_EVALUATIONS_FLAG,
	INSTANCE_AI_CONVERSATION_HISTORY_FLAG,
	INSTANCE_AI_EMPTY_PREFERENCES_NOTE_FLAG,
	UNPUBLISHED_WORKFLOWS_REMINDER_FLAG,
	INSTANCE_AI_NODE_USAGE_FLAG,
	NODE_VERSION_PICKER_FLAG,
	INSTANCE_AI_CONVERSATION_HISTORY_ENABLED_VARIANT,
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG,
	INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_ENABLED_VARIANT,
	INSTANCE_AI_SETUP_PANEL_FLAG,
	INSTANCE_AI_SETUP_PANEL_ENABLED_VARIANT,
	CONFIG_EVALUATIONS_ENABLED_VARIANT,
	type AppResponse,
} from '@n8n/api-types';

import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import { EngineV2ExecutionReader } from '@/executions/engine-v2-execution-reader.service';
import type { ExecutionIdV2 } from '@/executions/execution-id';
import { ExecutionListService } from '@/executions/execution-list.service';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import { OwnershipService } from '@/services/ownership.service';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import type { NodeCatalogService } from '@/node-catalog';
import {
	EngineV2RunAwaiter,
	type EngineV2RunOutcome,
} from '@/modules/engine-v2/engine-v2-run-awaiter.service';
import { pairAiGatewayServers } from '@/modules/mcp-registry/registry/mcp-registry-ai-gateway';
import { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import {
	braveSearchAiGatewayMockServer,
	firecrawlAiGatewayMockServer,
	firecrawlMockServer,
} from '@/modules/mcp-registry/registry/mock-servers';

import { InstanceAiMcpRegistryService } from '../mcp';
import type { InstanceContextService } from '../instance-context.service';
import { ENGINE_V2_CALL_TIMEOUT_MS } from '../instance-ai-execution-wait';

import {
	extractExecutionResult,
	extractExecutionDebugInfo,
	extractNodeOutput,
	formatExecutionError,
	resolveDataTableByIdOrName,
	resolveMetricProviders,
	truncateNodeOutput,
	redactExecuteNodeResult,
	truncateResultData,
} from '../instance-ai.adapter.service';
import { LlmJudgeProviderRegistry } from '@/evaluation.ee/llm-judge-provider-registry';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Collaboration stub that reports no editor write lock and records broadcasts. */
/**
 * Partial GlobalConfig for constructing the adapter. Every branch the constructor
 * reads eagerly has to be present: a missing one throws at construction time, far
 * from whatever the test was actually about.
 */
function globalConfigStub(
	overrides: {
		allowSendingParameterValues?: boolean;
		queueMode?: boolean;
		maxExecutionTimeout?: number;
		diagnosticsEnabled?: boolean;
		activityLogEnabled?: boolean;
	} = {},
): ConstructorParameters<typeof InstanceAiAdapterService>[1] {
	return {
		activityLog: { enabled: overrides.activityLogEnabled ?? true },
		ai: { allowSendingParameterValues: overrides.allowSendingParameterValues ?? false },
		diagnostics: { enabled: overrides.diagnosticsEnabled ?? false },
		executions: {
			mode: overrides.queueMode ? 'queue' : 'regular',
			maxTimeout: overrides.maxExecutionTimeout ?? 3600,
		},
		// Node usage is gated on the dependency index being wired too, which these tests do not
		// pass, so the value here only has to exist. See instance-ai.adapter.node-usage.test.ts.
		instanceAi: { nodeUsageEnabled: false },
	} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[1];
}

function createMockWorkflowCreationService() {
	return { createWorkflow: vi.fn() };
}

function createMockCollaborationService() {
	return {
		ensureWorkflowEditable: vi.fn().mockResolvedValue(undefined),
		broadcastWorkflowUpdate: vi.fn().mockResolvedValue(undefined),
	};
}

/** Type a fixture as the loaded execution the extractors take. */
function asExecution(execution: object): IExecutionResponse {
	return execution as unknown as IExecutionResponse;
}

/** The subset of a workflow node the adapter helpers read. */
type WorkflowNode = { name: string; type: string; onError?: string };

/** Build a minimal execution object that satisfies the shape read by the adapter helpers. */
function makeExecution(
	overrides: {
		status?: string;
		startedAt?: Date;
		stoppedAt?: Date;
		runData?: Record<string, ITaskData[]>;
		pinData?: IPinData;
		error?: Partial<ExecutionError>;
		workflowNodes?: WorkflowNode[];
		lastNodeExecuted?: string;
	} = {},
) {
	const runData = overrides.runData ?? {};
	return {
		id: 'exec-1',
		workflowId: 'wf-1',
		status: overrides.status ?? 'success',
		startedAt: overrides.startedAt ?? new Date('2026-01-01T00:00:00Z'),
		stoppedAt: overrides.stoppedAt ?? new Date('2026-01-01T00:01:00Z'),
		workflowData: {
			nodes: overrides.workflowNodes ?? [],
			connections: {},
		},
		data: {
			resultData: {
				runData,
				pinData: overrides.pinData,
				error: overrides.error,
				lastNodeExecuted: overrides.lastNodeExecuted,
			},
		} as unknown as IRunExecutionData,
	};
}

/** Build a task data entry with the given output items. */
function makeTaskData(
	outputItems: Array<Record<string, unknown>>,
	opts?: {
		error?: Error | Partial<ExecutionError>;
		executionStatus?: ITaskData['executionStatus'];
		startTime?: number;
		executionTime?: number;
	},
): ITaskData {
	return {
		startTime: opts?.startTime ?? 1000,
		executionTime: opts?.executionTime ?? 500,
		executionIndex: 0,
		source: [],
		data: {
			main: [outputItems.map((json) => ({ json }))],
		},
		...(opts?.error ? { error: opts.error } : {}),
		...(opts?.executionStatus ? { executionStatus: opts.executionStatus } : {}),
	} as unknown as ITaskData;
}

const FILTER_NODE: WorkflowNode = { name: 'Filter', type: 'n8n-nodes-base.filter' };

/**
 * Mock an execution where `node` ran once and emitted `outputs`, one item list
 * per output. `null` marks an output that never received data.
 */
function mockMultiOutputRun(outputs: Array<IDataObject[] | null>, node = FILTER_NODE) {
	const main = outputs.map((items) => items?.map((json) => ({ json })) ?? null);
	return asExecution(
		makeExecution({
			workflowNodes: [node],
			runData: { [node.name]: [{ ...makeTaskData([]), data: { main } }] },
		}),
	);
}

/** Node types that resolve every node to the given description. `new Workflow` needs `properties`. */
function nodeTypesWith(description: Partial<INodeTypeDescription>): NodeTypesProxy {
	const nodeTypes = mock<NodeTypesProxy>();
	nodeTypes.getByNameAndVersion.mockReturnValue({
		description: { properties: [], ...description },
	} as never);
	return nodeTypes;
}

/** Node types that resolve every node to a Filter: one declared output, two output names. */
function filterNodeTypes(): NodeTypesProxy {
	return nodeTypesWith({ outputs: [NodeConnectionTypes.Main], outputNames: ['Kept', 'Discarded'] });
}

/** Parse the JSON the adapter wrapped in untrusted-data boundary tags. */
function unwrapJson(wrapped: unknown): unknown {
	return JSON.parse(String(wrapped).split('\n').slice(1, -1).join('\n'));
}

// ---------------------------------------------------------------------------
// extractExecutionResult
// ---------------------------------------------------------------------------

describe('extractExecutionResult', () => {
	it('maps "error" status to "error"', async () => {
		const execution = asExecution(makeExecution({ status: 'error', error: { message: 'boom' } }));

		const result = await extractExecutionResult(execution);

		expect(result.status).toBe('error');
		expect(result.error).toBe('boom');
	});

	it('combines message, description, and upstream messages when the error is a deserialized NodeOperationError', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'error',
				error: {
					name: 'NodeOperationError',
					message: 'Bad request - please check your parameters',
					description: 'Your credit balance is too low to access the Anthropic API.',
					messages: ['400 {"type":"error","error":{"message":"credits"}}'],
				},
			}),
		);

		const result = await extractExecutionResult(execution, true);

		expect(result.error).toContain('Bad request - please check your parameters');
		expect(result.error).toContain('Your credit balance is too low');
		expect(result.error).toContain('Details:');
		expect(result.error).toContain('400');
	});

	it('suppresses upstream description and messages when allowSendingParameterValues is false', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'error',
				error: {
					name: 'NodeOperationError',
					message: 'Bad request - please check your parameters',
					description: 'Your credit balance is too low to access the Anthropic API.',
					messages: ['400 {"type":"error","error":{"message":"credits"}}'],
				},
			}),
		);

		const result = await extractExecutionResult(execution, false);

		expect(result.error).toContain('Bad request - please check your parameters');
		expect(result.error).not.toContain('Your credit balance is too low');
		expect(result.error).not.toContain('400');
		expect(result.error).toContain('instance AI privacy setting');
	});

	it('maps "crashed" status to "error"', async () => {
		const execution = asExecution(makeExecution({ status: 'crashed' }));

		const result = await extractExecutionResult(execution);

		expect(result.status).toBe('error');
		expect(result).not.toHaveProperty('cancelled');
	});

	it('maps "running" status to "running"', async () => {
		const execution = asExecution(makeExecution({ status: 'running' }));

		const result = await extractExecutionResult(execution);

		expect(result.status).toBe('running');
	});

	it('maps "new" status to "running"', async () => {
		const execution = asExecution(makeExecution({ status: 'new' }));

		const result = await extractExecutionResult(execution);

		expect(result.status).toBe('running');
	});

	it('maps "waiting" status to "waiting"', async () => {
		const execution = asExecution(makeExecution({ status: 'waiting' }));

		const result = await extractExecutionResult(execution);

		expect(result.status).toBe('waiting');
	});

	it('maps "success" status to "success"', async () => {
		const startedAt = new Date('2026-02-01T10:00:00Z');
		const stoppedAt = new Date('2026-02-01T10:01:30Z');
		const execution = asExecution(makeExecution({ status: 'success', startedAt, stoppedAt }));

		const result = await extractExecutionResult(execution);

		expect(result.status).toBe('success');
		expect(result.startedAt).toBe(startedAt.toISOString());
		expect(result.finishedAt).toBe(stoppedAt.toISOString());
	});

	it('maps "canceled" status to "error", with a message when the run recorded no error', async () => {
		const execution = asExecution(makeExecution({ status: 'canceled' }));

		const result = await extractExecutionResult(execution);

		expect(result).toMatchObject({
			status: 'error',
			error: 'Execution was cancelled',
			cancelled: true,
		});
	});

	it('keeps the error that a canceled run recorded', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'canceled',
				error: { message: 'The execution was cancelled manually' },
			}),
		);

		const result = await extractExecutionResult(execution);

		expect(result).toMatchObject({
			status: 'error',
			error: expect.stringContaining('The execution was cancelled manually'),
			cancelled: true,
		});
	});

	it('maps "unknown" status to "unknown"', async () => {
		const execution = asExecution(makeExecution({ status: 'unknown' }));

		const result = await extractExecutionResult(execution);

		expect(result.status).toBe('unknown');
	});

	it('includes node output data when includeOutputData is true', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: {
					'Set Node': [makeTaskData([{ id: 1, name: 'Alice' }])],
				},
			}),
		);

		const result = await extractExecutionResult(execution, true);

		expect(result.data).toBeDefined();
		// After prompt-injection hardening, node output is wrapped in boundary tags
		expect(result.data!['Set Node']).toContain('<untrusted_data');
		expect(result.data!['Set Node']).toContain('"id": 1');
		expect(result.data!['Set Node']).toContain('"name": "Alice"');
	});

	it('groups the output data of a multi-output node per output', async () => {
		const execution = mockMultiOutputRun([[{ text: '$TSLA' }], [{ text: 'plain' }]]);

		const result = await extractExecutionResult(execution, true, filterNodeTypes());

		expect(unwrapJson(result.data!.Filter)).toEqual({
			outputs: [
				{ index: 0, name: 'Kept', items: [{ text: '$TSLA' }] },
				{ index: 1, name: 'Discarded', items: [{ text: 'plain' }] },
			],
			totalItems: 2,
		});
	});

	it('reports a null output as empty', async () => {
		const execution = mockMultiOutputRun([null, [{ id: 1 }]]);

		const result = await extractExecutionResult(execution, true);

		expect(unwrapJson(result.data!.Filter)).toEqual({
			outputs: [
				{ index: 0, items: [] },
				{ index: 1, items: [{ id: 1 }] },
			],
			totalItems: 1,
		});
	});

	it('excludes node output data when includeOutputData is false', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: {
					'Set Node': [makeTaskData([{ id: 1 }])],
				},
			}),
		);

		const result = await extractExecutionResult(execution, false);

		expect(result.data).toBeUndefined();
	});

	it('omits data field when runData has no output items', async () => {
		const emptyTaskData: ITaskData = {
			startTime: 1000,
			executionTime: 100,
			executionIndex: 0,
			source: [],
			data: { main: [[]] },
		} as unknown as ITaskData;

		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Empty Node': [emptyTaskData] },
			}),
		);

		const result = await extractExecutionResult(execution, true);

		expect(result.data).toBeUndefined();
	});

	it('includes node-level errors even when the execution completed successfully', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: {
					geocode_city: [
						makeTaskData([], {
							executionStatus: 'error',
							error: {
								name: 'UnexpectedError',
								message: 'The node has a supplyData method but no execute method.',
							},
						}),
					],
				},
			}),
		);

		const result = await extractExecutionResult(execution, false);

		expect(result.status).toBe('success');
		expect(result.error).toBeUndefined();
		expect(result.nodeErrors).toEqual([
			{
				nodeName: 'geocode_city',
				message: 'The node has a supplyData method but no execute method.',
			},
		]);
	});

	it('omits errors on nodes configured to continue on error', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				workflowNodes: [
					{
						name: 'Fallback Lookup',
						type: 'n8n-nodes-base.httpRequest',
						onError: 'continueErrorOutput',
					},
				],
				runData: {
					'Fallback Lookup': [
						makeTaskData([], {
							executionStatus: 'error',
							error: { name: 'NodeApiError', message: 'Not found' },
						}),
					],
				},
			}),
		);

		const result = await extractExecutionResult(execution, false);

		expect(result.nodeErrors).toBeUndefined();
	});

	it('reports a single entry for a node that errored on multiple runs', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: {
					geocode_city: [
						makeTaskData([], {
							executionStatus: 'error',
							error: { name: 'UnexpectedError', message: 'boom 1' },
						}),
						makeTaskData([], {
							executionStatus: 'error',
							error: { name: 'UnexpectedError', message: 'boom 2' },
						}),
					],
				},
			}),
		);

		const result = await extractExecutionResult(execution, false);

		expect(result.nodeErrors).toEqual([{ nodeName: 'geocode_city', message: 'boom 1' }]);
	});
});

// ---------------------------------------------------------------------------
// formatExecutionError
// ---------------------------------------------------------------------------

/** An execution the redaction service processed for a viewer who may not see its data. */
function makeRedactedExecution(reason = 'workflow_redaction_policy') {
	const execution = makeExecution({
		status: 'error',
		runData: {
			Trigger: [
				{
					...makeTaskData([]),
					data: { main: [[{ json: {}, redaction: { redacted: true, reason } }]] },
				},
			],
			HTTP: [
				{
					...makeTaskData([]),
					data: undefined,
					redactedError: { type: 'NodeApiError', httpCode: '401' },
				} as unknown as ITaskData,
			],
		},
	});
	execution.data.resultData.redactedError = { type: 'NodeApiError', httpCode: '401' };
	execution.data.redactionInfo = { isRedacted: true, reason, canReveal: false };
	return asExecution(execution);
}

describe('redacted executions', () => {
	it('reports the redaction and no output items on the result', async () => {
		const result = await extractExecutionResult(makeRedactedExecution(), true);

		expect(result.redaction).toEqual({ reason: 'workflow_redaction_policy', canReveal: false });
		expect(result.data).toBeUndefined();
		expect(result.executedNodeNames).toEqual(['Trigger', 'HTTP']);
		expect(result.error).toBe('NodeApiError error (401) (details hidden by n8n)');
		expect(result.nodeErrors).toEqual([
			{ nodeName: 'HTTP', message: 'NodeApiError error (401) (details hidden by n8n)' },
		]);
	});

	it('returns no items from node output', async () => {
		const result = await extractNodeOutput(makeRedactedExecution(), 'Trigger');

		expect(result).toEqual({
			nodeName: 'Trigger',
			outputs: [],
			totalItems: 0,
			returned: { from: 0, to: 0 },
			redaction: { reason: 'workflow_redaction_policy', canReveal: false },
		});
	});

	it('names the failed node from its redacted error in debug info', async () => {
		const result = await extractExecutionDebugInfo(
			makeRedactedExecution(),
			true,
			mock<NodeTypesProxy>(),
		);

		expect(result.redaction).toEqual({ reason: 'workflow_redaction_policy', canReveal: false });
		expect(result.failedNode).toEqual({
			name: 'HTTP',
			type: 'unknown',
			error: 'NodeApiError error (401) (details hidden by n8n)',
		});
		expect(result.nodeTrace.find((node) => node.name === 'HTTP')?.status).toBe('error');
	});
});

describe('formatExecutionError', () => {
	const nodeOpError = {
		name: 'NodeOperationError',
		message: 'Bad request - please check your parameters',
		description: 'Your credit balance is too low to access the Anthropic API.',
		messages: ['400 {"type":"error","error":{"message":"low balance"}}'],
	} as ExecutionError;

	describe('with upstream details enabled (allowSendingParameterValues=true)', () => {
		it('returns message + description + upstream messages for a NodeOperationError shape', () => {
			const result = formatExecutionError(nodeOpError, true);

			expect(result).toContain('Bad request - please check your parameters');
			expect(result).toContain('Your credit balance is too low');
			expect(result).toContain('Details:');
			expect(result).toContain('low balance');
		});

		it('returns just the message when description and messages are absent', () => {
			const result = formatExecutionError(
				{
					name: 'WorkflowOperationError',
					message: 'something went wrong',
				} as ExecutionError,
				true,
			);

			expect(result).toBe('something went wrong');
		});

		it('does not duplicate description when it equals the message', () => {
			const result = formatExecutionError(
				{
					name: 'WorkflowOperationError',
					message: 'identical',
					description: 'identical',
				} as ExecutionError,
				true,
			);

			expect(result).toBe('identical');
		});

		it('joins multiple upstream messages with a separator', () => {
			const result = formatExecutionError(
				{
					name: 'NodeApiError',
					message: 'API error',
					messages: ['first', 'second', 'third'],
				} as ExecutionError,
				true,
			);

			expect(result).toContain('Details: first | second | third');
		});

		it('truncates oversized output to keep the agent context bounded', () => {
			const huge = 'x'.repeat(10_000);
			const result = formatExecutionError(
				{
					name: 'NodeApiError',
					message: 'API error',
					messages: [huge],
				} as ExecutionError,
				true,
			);

			expect(result.length).toBeLessThanOrEqual(4_001); // MAX_ERROR_CHARS + ellipsis
			expect(result.endsWith('…')).toBe(true);
		});

		it('returns "Unknown error" for an empty error object', () => {
			const result = formatExecutionError({} as ExecutionError, true);

			expect(result).toBe('Unknown error');
		});
	});

	describe('with upstream details suppressed (allowSendingParameterValues=false)', () => {
		it('omits description and upstream messages and adds a hint to ask the user', () => {
			const result = formatExecutionError(nodeOpError, false);

			expect(result).toContain('Bad request - please check your parameters');
			expect(result).not.toContain('Your credit balance is too low');
			expect(result).not.toContain('low balance');
			expect(result).not.toContain('Details:');
			expect(result).toContain('instance AI privacy setting');
			expect(result).toContain('ask the user');
		});

		it('does not append the suppression hint when there are no upstream details to suppress', () => {
			// A bare message has nothing to gate, so the hint would be misleading.
			const result = formatExecutionError(
				{
					name: 'WorkflowOperationError',
					message: 'just a message',
				} as ExecutionError,
				false,
			);

			expect(result).toBe('just a message');
		});

		it('appends the suppression hint when only description is present', () => {
			const result = formatExecutionError(
				{
					name: 'NodeOperationError',
					message: 'top',
					description: 'sensitive upstream payload',
				} as ExecutionError,
				false,
			);

			expect(result).toContain('top');
			expect(result).not.toContain('sensitive upstream payload');
			expect(result).toContain('instance AI privacy setting');
		});
	});
});

// ---------------------------------------------------------------------------
// redactExecuteNodeResult
// ---------------------------------------------------------------------------

describe('redactExecuteNodeResult', () => {
	const successResult = (items: Array<{ json: Record<string, unknown> }>) =>
		({ status: 'success', output: [items] }) as Parameters<typeof redactExecuteNodeResult>[0];

	it('reports a redacted successful run without output', () => {
		const result = redactExecuteNodeResult(
			{ status: 'redacted', failed: false, reason: 'workflow_redaction_policy' },
			true,
		);

		expect(result).toEqual({
			status: 'success',
			output: '',
			outputSuppressed:
				'The node executed successfully, but n8n redacted its output for this user (workflow_redaction_policy). ' +
				'n8n hides the data of every run like this one, so do not run the node again to see it. Tell the user that n8n redacted the data.',
			redaction: { reason: 'workflow_redaction_policy', canReveal: false },
		});
	});

	it('tells the model to use another credential when the credential is the reason', () => {
		const result = redactExecuteNodeResult(
			{ status: 'redacted', failed: false, reason: 'credential_inaccessible' },
			true,
		);

		expect(result).toMatchObject({
			status: 'success',
			outputSuppressed: expect.stringContaining(
				'Use a credential that the user owns or that is shared with them.',
			),
		});
	});

	it('reports a redacted failed run with only the error type', () => {
		const result = redactExecuteNodeResult(
			{
				status: 'redacted',
				failed: true,
				reason: 'credential_inaccessible',
				error: { type: 'NodeApiError', httpCode: '401' },
			},
			true,
		);

		expect(result).toEqual({
			status: 'error',
			error: {
				message: 'NodeApiError error (401) (details hidden by n8n)',
				description:
					'The node used a credential that is not owned by or shared with the user, so n8n hides the data. ' +
					'Do not run the node again with this credential. Use a credential that the user owns or that is shared with them.',
				nodeErrorType: 'NodeApiError',
			},
			redaction: { reason: 'credential_inaccessible', canReveal: false },
		});
	});

	it('keeps the description of a refused run when sending values is not allowed', () => {
		const result = redactExecuteNodeResult(
			{
				status: 'error',
				error: {
					message: 'Node "Node" uses the credential "Bot", which you cannot use',
					description: 'Ask its owner to share this credential with you.',
					refused: true,
				},
			},
			false,
		);

		expect(result).toEqual({
			status: 'error',
			error: {
				message: 'Node "Node" uses the credential "Bot", which you cannot use',
				description: 'Ask its owner to share this credential with you.',
			},
		});
	});

	it('keeps the stored output files', () => {
		const files = [{ fileId: 'f-1', fileName: 'a.png', mimeType: 'image/png', sizeBytes: 3 }];
		const skippedFiles = { total: 1, files: [{ fileName: 'b.png', reason: 'larger than 50 MB' }] };

		const result = redactExecuteNodeResult(
			{ status: 'success', output: [[{ json: {} }]], files, skippedFiles },
			true,
		);

		expect(result).toMatchObject({ status: 'success', files, skippedFiles });
	});

	it('returns the items inside the untrusted-data boundary when sending values is allowed', () => {
		const result = redactExecuteNodeResult(successResult([{ json: { id: 1 } }]), true);

		expect(result.status).toBe('success');
		if (result.status !== 'success') return;
		expect(result.output).toContain('<untrusted_data source="execution-output">');
		expect(result.output).toContain('"id": 1');
		expect(result.output.trimEnd().endsWith('</untrusted_data>')).toBe(true);
	});

	it('caps oversized output and reports shown vs total items', () => {
		const items = Array.from({ length: 100 }, (_, i) => ({
			json: { id: i, payload: 'x'.repeat(80) },
		}));

		const result = redactExecuteNodeResult(successResult(items), true);

		expect(result.status).toBe('success');
		if (result.status !== 'success') return;
		expect(result.truncated).toEqual(
			expect.objectContaining({ totalItems: 100, shownItems: expect.any(Number) }),
		);
		const shown = result.truncated?.shownItems ?? 0;
		expect(shown).toBeLessThan(100);
		expect(result.output.match(/"payload"/g)).toHaveLength(shown);
	});

	it('suppresses output items when sending values is disabled', () => {
		const result = redactExecuteNodeResult(successResult([{ json: { secret: 'x' } }]), false);

		expect(result).toEqual({
			status: 'success',
			output: '',
			outputSuppressed: expect.stringContaining('privacy setting'),
		});
	});

	it('suppresses upstream error details when sending values is disabled', () => {
		const result = redactExecuteNodeResult(
			{
				status: 'error',
				error: { message: 'boom', description: 'api key leaked', nodeErrorType: 'NodeApiError' },
			},
			false,
		);

		expect(result).toEqual({
			status: 'error',
			error: {
				message: 'boom',
				description: expect.stringContaining('suppressed'),
				nodeErrorType: 'NodeApiError',
			},
		});
	});

	it('caps an oversized error description when sending values is allowed', () => {
		const result = redactExecuteNodeResult(
			{ status: 'error', error: { message: 'boom', description: 'y'.repeat(10_000) } },
			true,
		);

		expect(result.status).toBe('error');
		if (result.status !== 'error') return;
		expect(result.error.description?.length).toBeLessThanOrEqual(4_001);
	});
});

// ---------------------------------------------------------------------------
// truncateNodeOutput
// ---------------------------------------------------------------------------

describe('truncateNodeOutput', () => {
	it('returns items unchanged when total serialized size is within limit', () => {
		const items = [{ id: 1 }, { id: 2 }, { id: 3 }];

		const result = truncateNodeOutput(items);

		expect(result).toEqual(items);
	});

	it('truncates large data and returns a summary object', () => {
		// Each item ~110 chars of JSON → 100 items ≈ 11,000 chars (over 5,000 limit)
		const items = Array.from({ length: 100 }, (_, i) => ({
			id: i,
			payload: 'x'.repeat(80),
		}));

		const result = truncateNodeOutput(items);

		expect(result).toEqual(
			expect.objectContaining({
				truncated: true,
				totalItems: 100,
				message: expect.stringContaining('get-node-output'),
			}),
		);
		// shownItems should be less than totalItems
		const summary = result as { shownItems: number; items: unknown[] };
		expect(summary.shownItems).toBeLessThan(100);
		expect(summary.items.length).toBe(summary.shownItems);
	});

	it('handles items where a single item exceeds the limit', () => {
		const items = [{ data: 'x'.repeat(20_000) }];

		const result = truncateNodeOutput(items);

		// The single item is too large to fit, so zero items are shown
		const summary = result as {
			shownItems: number;
			truncated: boolean;
			items: unknown[];
			totalItems: number;
		};
		expect(summary.truncated).toBe(true);
		expect(summary.totalItems).toBe(1);
		expect(summary.shownItems).toBe(0);
		expect(summary.items).toEqual([]);
	});

	it('keeps nested objects intact when within size limit', () => {
		const items = [
			{
				user: { name: 'Alice', address: { city: 'Berlin' } },
				tags: ['admin', 'user'],
			},
		];

		const result = truncateNodeOutput(items);

		expect(result).toEqual(items);
	});

	it('returns empty array unchanged', () => {
		const items: unknown[] = [];
		// Serialized "[]" is 2 chars, well within the limit
		const result = truncateNodeOutput(items);
		expect(result).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// truncateResultData
// ---------------------------------------------------------------------------

describe('truncateResultData', () => {
	it('returns result data unchanged when within character limit', () => {
		const data = {
			'Node A': [{ id: 1 }],
			'Node B': [{ id: 2 }],
		};

		const result = truncateResultData(data);

		expect(result).toEqual(data);
	});

	it('truncates large result data and adds per-node summaries', () => {
		// Create result data that exceeds 20,000 chars total
		const largeItems = Array.from({ length: 200 }, (_, i) => ({
			id: i,
			data: 'x'.repeat(300),
		}));
		const data: Record<string, unknown> = {
			'Big Node': largeItems,
		};

		const result = truncateResultData(data);

		const nodeResult = result['Big Node'] as {
			_itemCount: number;
			_truncated: boolean;
			_firstItemPreview: unknown;
		};
		expect(nodeResult._truncated).toBe(true);
		expect(nodeResult._itemCount).toBe(200);
		expect(nodeResult._firstItemPreview).toBeDefined();
	});

	it('passes through non-array values unchanged during truncation', () => {
		// Mix of large array and a scalar → scalar passes through
		const bigArray = Array.from({ length: 200 }, (_, i) => ({
			id: i,
			data: 'x'.repeat(300),
		}));
		const data: Record<string, unknown> = {
			'Big Node': bigArray,
			'Scalar Node': 'just a string',
		};

		const result = truncateResultData(data);

		expect(result['Scalar Node']).toBe('just a string');
	});

	it('passes through empty arrays unchanged during truncation', () => {
		const bigArray = Array.from({ length: 200 }, (_, i) => ({
			id: i,
			data: 'x'.repeat(300),
		}));
		const data: Record<string, unknown> = {
			'Big Node': bigArray,
			'Empty Node': [],
		};

		const result = truncateResultData(data);

		expect(result['Empty Node']).toEqual([]);
	});

	it('collapses the item arrays of each output for a multi-output node', () => {
		const bigItems = Array.from({ length: 200 }, (_, i) => ({ id: i, data: 'x'.repeat(300) }));
		const data: Record<string, unknown> = {
			Filter: {
				outputs: [
					{ index: 0, name: 'Kept', items: bigItems },
					{ index: 1, name: 'Discarded', items: [] },
				],
				totalItems: 200,
			},
		};

		const result = truncateResultData(data);

		expect(result.Filter).toEqual({
			outputs: [
				{
					index: 0,
					name: 'Kept',
					items: { _itemCount: 200, _truncated: true, _firstItemPreview: bigItems[0] },
				},
				{ index: 1, name: 'Discarded', items: [] },
			],
			totalItems: 200,
		});
	});
});

// ---------------------------------------------------------------------------
// extractExecutionDebugInfo
// ---------------------------------------------------------------------------

describe('extractExecutionDebugInfo', () => {
	it('builds a node trace from run data', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				workflowNodes: [
					{ name: 'Start', type: 'n8n-nodes-base.start' },
					{ name: 'HTTP', type: 'n8n-nodes-base.httpRequest' },
				],
				runData: {
					Start: [makeTaskData([{ ok: true }], { startTime: 1000, executionTime: 100 })],
					HTTP: [makeTaskData([{ response: 'ok' }], { startTime: 1100, executionTime: 200 })],
				},
			}),
		);

		const result = await extractExecutionDebugInfo(execution);

		expect(result.status).toBe('success');
		expect(result.nodeTrace).toHaveLength(2);

		const startTrace = result.nodeTrace.find((n) => n.name === 'Start');
		expect(startTrace).toBeDefined();
		expect(startTrace!.type).toBe('n8n-nodes-base.start');
		expect(startTrace!.status).toBe('success');

		const httpTrace = result.nodeTrace.find((n) => n.name === 'HTTP');
		expect(httpTrace).toBeDefined();
		expect(httpTrace!.type).toBe('n8n-nodes-base.httpRequest');
		expect(httpTrace!.status).toBe('success');
	});

	it('captures failed node information', async () => {
		const nodeError = new Error('Connection refused');
		const execution = asExecution(
			makeExecution({
				status: 'error',
				error: { message: 'Workflow failed' },
				workflowNodes: [
					{ name: 'Start', type: 'n8n-nodes-base.start' },
					{ name: 'HTTP', type: 'n8n-nodes-base.httpRequest' },
				],
				runData: {
					Start: [makeTaskData([{ ok: true }], { startTime: 1000, executionTime: 100 })],
					HTTP: [
						makeTaskData([{ input: 'data' }], {
							error: nodeError,
							startTime: 1100,
							executionTime: 50,
						}),
					],
				},
			}),
		);

		const result = await extractExecutionDebugInfo(execution);

		expect(result.status).toBe('error');
		expect(result.failedNode).toBeDefined();
		expect(result.failedNode!.name).toBe('HTTP');
		expect(result.failedNode!.type).toBe('n8n-nodes-base.httpRequest');
		expect(result.failedNode!.error).toBe('Connection refused');
	});

	it('formats failed node error from a deserialized NodeOperationError shape (no Error prototype)', async () => {
		// After unflattenData, the persisted error is a plain object with the
		// NodeOperationError fields but no Error prototype. The formatter must
		// still surface message + description + upstream messages.
		const deserialized: Partial<ExecutionError> = {
			name: 'NodeOperationError',
			message: 'Bad request - please check your parameters',
			description: 'Your credit balance is too low to access the Anthropic API.',
			messages: ['400 {"type":"error","error":{"message":"low balance"}}'],
		};
		const execution = asExecution(
			makeExecution({
				status: 'error',
				workflowNodes: [{ name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent' }],
				runData: {
					'AI Agent': [
						makeTaskData([{ chatInput: 'Hello' }], {
							error: deserialized,
							startTime: 1100,
							executionTime: 50,
						}),
					],
				},
			}),
		);

		const result = await extractExecutionDebugInfo(execution, true);

		expect(result.failedNode).toBeDefined();
		expect(result.failedNode!.error).not.toBe('[object Object]');
		expect(result.failedNode!.error).toContain('Bad request');
		expect(result.failedNode!.error).toContain('Your credit balance is too low');
		expect(result.failedNode!.error).toContain('Details:');
		expect(result.failedNode!.error).toContain('low balance');
	});

	it('suppresses upstream description and messages on the failed node when allowSendingParameterValues is false', async () => {
		const deserialized: Partial<ExecutionError> = {
			name: 'NodeOperationError',
			message: 'Bad request - please check your parameters',
			description: 'Your credit balance is too low to access the Anthropic API.',
			messages: ['400 {"type":"error","error":{"message":"low balance"}}'],
		};
		const execution = asExecution(
			makeExecution({
				status: 'error',
				workflowNodes: [{ name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent' }],
				runData: {
					'AI Agent': [makeTaskData([{ chatInput: 'Hello' }], { error: deserialized })],
				},
			}),
		);

		const result = await extractExecutionDebugInfo(execution, false);

		expect(result.failedNode!.error).toContain('Bad request');
		expect(result.failedNode!.error).not.toContain('Your credit balance is too low');
		expect(result.failedNode!.error).not.toContain('low balance');
		expect(result.failedNode!.error).toContain('instance AI privacy setting');
	});

	it('uses "unknown" type when node is not in workflowData', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				workflowNodes: [], // no workflow nodes
				runData: {
					'Mystery Node': [makeTaskData([{ foo: 'bar' }])],
				},
			}),
		);

		const result = await extractExecutionDebugInfo(execution);

		expect(result.nodeTrace).toHaveLength(1);
		expect(result.nodeTrace[0].type).toBe('unknown');
	});

	it('computes startedAt and finishedAt from task data timing', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				workflowNodes: [{ name: 'Node A', type: 'test.type' }],
				runData: {
					'Node A': [
						makeTaskData([{ ok: true }], { startTime: 1704067200000, executionTime: 5000 }),
					],
				},
			}),
		);

		const result = await extractExecutionDebugInfo(execution);

		const trace = result.nodeTrace[0];
		expect(trace.startedAt).toBe(new Date(1704067200000).toISOString());
		expect(trace.finishedAt).toBe(new Date(1704067200000 + 5000).toISOString());
	});

	// ── resolvedParameters on failedNode ──────────────────────────────────────

	describe('failedNode.resolvedParameters', () => {
		const debugNodeTypes = mock<NodeTypesProxy>();

		/** Build an execution that has a full workflow snapshot + a failed node entry. */
		function makeFailedExecution(opts: {
			nodes: INode[];
			connections: IConnections;
			failedNodeName: string;
			parentRunData: Record<string, ITaskData[]>;
			error?: Error | Partial<ExecutionError>;
		}) {
			return {
				id: 'exec-1',
				mode: 'manual',
				status: 'error',
				startedAt: new Date('2026-01-01T00:00:00Z'),
				stoppedAt: new Date('2026-01-01T00:00:01Z'),
				workflowData: {
					id: 'wf-1',
					name: 'Test Workflow',
					nodes: opts.nodes,
					connections: opts.connections,
					settings: {},
				},
				data: {
					resultData: {
						runData: {
							...opts.parentRunData,
							[opts.failedNodeName]: [
								makeTaskData([], {
									error: opts.error ?? new Error("Referenced node doesn't exist"),
									startTime: 2000,
									executionTime: 10,
								}),
							],
						},
					},
				} as unknown as IRunExecutionData,
			};
		}

		it('surfaces the offending expression in failedExpressions when resolution itself threw', async () => {
			const trigger = makeNode('Trigger', 'n8n-nodes-base.manualTrigger');
			const failed = makeNode('Edit Fields', 'n8n-nodes-base.set', {
				assignments: {
					assignments: [
						{ name: 'foo', value: 'bar', type: 'string' },
						{ name: 'baz', value: '={{ $node["DoesNotExist"].json.x }}', type: 'string' },
					],
				},
			});
			const execution = asExecution(
				makeFailedExecution({
					nodes: [trigger, failed],
					connections: connect('Trigger', 'Edit Fields'),
					failedNodeName: 'Edit Fields',
					parentRunData: { Trigger: [makeTaskData([{}])] },
				}),
			);

			const result = await extractExecutionDebugInfo(execution, true, debugNodeTypes);

			expect(result.failedNode?.name).toBe('Edit Fields');
			const bundle = result.failedNode?.resolvedParameters;
			expect(bundle).toBeDefined();
			expect(bundle?.failedExpressions).toHaveLength(1);
			expect(bundle?.failedExpressions[0]).toMatchObject({
				path: 'assignments.assignments[1].value',
				raw: '={{ $node["DoesNotExist"].json.x }}',
				reason: 'expression-error',
			});
			// `nodeName` is intentionally omitted — `failedNode.name` already has it.
			expect((bundle as Record<string, unknown>)?.nodeName).toBeUndefined();
		});

		it('surfaces silent empty-resolution expressions even when runtime threw a different error', async () => {
			const trigger = makeNode('Trigger', 'n8n-nodes-base.manualTrigger');
			const failed = makeNode('HTTP', 'n8n-nodes-base.httpRequest', {
				// Pure expression that resolves to undefined — caught by the empty-resolution
				// heuristic. (Template concatenations like `={{ $json.missing }}/api` resolve
				// to a non-empty string "undefined/api" and are NOT flagged today.)
				url: '={{ $json.missing }}',
			});
			const execution = asExecution(
				makeFailedExecution({
					nodes: [trigger, failed],
					connections: connect('Trigger', 'HTTP'),
					failedNodeName: 'HTTP',
					parentRunData: { Trigger: [makeTaskData([{}])] },
				}),
			);

			const result = await extractExecutionDebugInfo(execution, true, debugNodeTypes);

			const bundle = result.failedNode?.resolvedParameters;
			expect(bundle?.emptyResolutions).toEqual([
				expect.objectContaining({ path: 'url', raw: '={{ $json.missing }}' }),
			]);
		});

		it('omits resolvedParameters when allowSendingParameterValues is false', async () => {
			const trigger = makeNode('Trigger', 'n8n-nodes-base.manualTrigger');
			const failed = makeNode('Edit Fields', 'n8n-nodes-base.set', {
				value: '={{ $json.x }}',
			});
			const execution = asExecution(
				makeFailedExecution({
					nodes: [trigger, failed],
					connections: connect('Trigger', 'Edit Fields'),
					failedNodeName: 'Edit Fields',
					parentRunData: { Trigger: [makeTaskData([{ x: 'hidden' }])] },
				}),
			);

			const result = await extractExecutionDebugInfo(execution, false, debugNodeTypes);

			expect(result.failedNode?.resolvedParameters).toBeUndefined();
		});

		it('omits resolvedParameters when nodeTypes is not passed (caller opted out)', async () => {
			const trigger = makeNode('Trigger', 'n8n-nodes-base.manualTrigger');
			const failed = makeNode('Edit Fields', 'n8n-nodes-base.set', { value: '={{ $json.x }}' });
			const execution = asExecution(
				makeFailedExecution({
					nodes: [trigger, failed],
					connections: connect('Trigger', 'Edit Fields'),
					failedNodeName: 'Edit Fields',
					parentRunData: { Trigger: [makeTaskData([{ x: 'ok' }])] },
				}),
			);

			const result = await extractExecutionDebugInfo(
				execution,
				true,
				// nodeTypes intentionally omitted
			);

			expect(result.failedNode).toBeDefined();
			expect(result.failedNode?.resolvedParameters).toBeUndefined();
		});

		it('still returns debug info when the resolution helper itself throws', async () => {
			// Failed node is present in runData but missing from the workflow snapshot →
			// extractResolvedNodeParameters throws "Node X not found in execution snapshot".
			const trigger = makeNode('Trigger', 'n8n-nodes-base.manualTrigger');
			const execution = asExecution(
				makeFailedExecution({
					nodes: [trigger], // failed node intentionally missing
					connections: {},
					failedNodeName: 'Missing Node',
					parentRunData: { Trigger: [makeTaskData([{}])] },
				}),
			);

			const result = await extractExecutionDebugInfo(execution, true, debugNodeTypes);

			expect(result.failedNode?.name).toBe('Missing Node');
			expect(result.failedNode?.resolvedParameters).toBeUndefined();
		});

		it('resolves against the item index the runtime tagged on the error (not item 0)', async () => {
			// Failure on item 3 of the parent's output — ExpressionError records
			// `context.itemIndex: 3` so the resolution view should target item 3,
			// not the default of 0.
			const trigger = makeNode('Trigger', 'n8n-nodes-base.manualTrigger');
			const failed = makeNode('Edit Fields', 'n8n-nodes-base.set', {
				value: '={{ $json.label }}',
			});
			const execution = asExecution(
				makeFailedExecution({
					nodes: [trigger, failed],
					connections: connect('Trigger', 'Edit Fields'),
					failedNodeName: 'Edit Fields',
					parentRunData: {
						Trigger: [
							makeTaskData([
								{ label: 'item-0' },
								{ label: 'item-1' },
								{ label: 'item-2' },
								{ label: 'item-3-the-culprit' },
							]),
						],
					},
					error: {
						name: 'ExpressionError',
						message: 'boom on item 3',
						context: { itemIndex: 3 },
					},
				}),
			);

			const result = await extractExecutionDebugInfo(execution, true, debugNodeTypes);

			const bundle = result.failedNode?.resolvedParameters;
			expect(bundle?.itemIndex).toBe(3);
			// `value` was `={{ $json.label }}`; against item 3 it should resolve to
			// 'item-3-the-culprit', proving we used the runtime-tagged index.
			const resolved = bundle?.resolved;
			expect(typeof resolved).toBe('string');
			expect(resolved as string).toContain('item-3-the-culprit');
		});
	});
});

// ---------------------------------------------------------------------------
// Search cache key uniqueness
// ---------------------------------------------------------------------------

describe('search cache key via JSON.stringify', () => {
	it('produces different keys for different queries', () => {
		const key1 = JSON.stringify(['query1', {}]);
		const key2 = JSON.stringify(['query2', {}]);

		expect(key1).not.toBe(key2);
	});

	it('produces different keys for same query with different options', () => {
		const key1 = JSON.stringify(['search', { maxResults: 5 }]);
		const key2 = JSON.stringify(['search', { maxResults: 10 }]);

		expect(key1).not.toBe(key2);
	});

	it('produces the same key for identical query and options', () => {
		const key1 = JSON.stringify(['search', { maxResults: 5, includeDomains: ['example.com'] }]);
		const key2 = JSON.stringify(['search', { maxResults: 5, includeDomains: ['example.com'] }]);

		expect(key1).toBe(key2);
	});

	it('produces different keys when options have different domain lists', () => {
		const key1 = JSON.stringify(['search', { includeDomains: ['a.com'] }]);
		const key2 = JSON.stringify(['search', { includeDomains: ['b.com'] }]);

		expect(key1).not.toBe(key2);
	});

	it('distinguishes between empty options and undefined options (normalized to {})', () => {
		// The adapter normalizes undefined options to {} via `options ?? {}`
		const key1 = JSON.stringify(['search', {}]);
		const key2 = JSON.stringify(['search', { excludeDomains: [] }]);

		expect(key1).not.toBe(key2);
	});
});

// ---------------------------------------------------------------------------
// extractNodeOutput
// ---------------------------------------------------------------------------

describe('extractNodeOutput', () => {
	it('returns paginated items from a node', async () => {
		const items = Array.from({ length: 25 }, (_, i) => ({ json: { id: i } }));
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Set Node': [makeTaskData(items.map((item) => item.json))] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Set Node');

		expect(result.nodeName).toBe('Set Node');
		expect(result.totalItems).toBe(25);
		expect(result.outputs[0].items).toHaveLength(10); // default maxItems
		expect(result.returned).toEqual({ from: 0, to: 10 });
	});

	it("reads a sub-node's run, which is recorded under its connection type", async () => {
		// A model, memory or tool never writes a `main` output. Without this the
		// node was found but reported no items at all, which reads as "the model
		// returned nothing".
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: {
					'OpenAI Chat Model': [
						{
							startTime: 1000,
							executionTime: 500,
							executionIndex: 0,
							executionStatus: 'success',
							source: [],
							data: { ai_languageModel: [[{ json: { response: 'four' } }]] },
						} as ITaskData,
					],
				},
			}),
		);

		const result = await extractNodeOutput(execution, 'OpenAI Chat Model');

		expect(result.totalItems).toBe(1);
		expect(result.outputs[0].items[0]).toContain('"response": "four"');
	});

	// A sub-node records one run for each call its owner made, and the refusals
	// on a step run send the caller here to read them. Reading the last run only
	// hid every earlier call.
	it('reads every call a sub-node made, in call order', async () => {
		const call = (response: string, executionIndex: number) =>
			({
				startTime: 1000,
				executionTime: 5,
				executionIndex,
				executionStatus: 'success',
				source: [],
				data: { ai_tool: [[{ json: { response } }]] },
			}) as ITaskData;
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Search Tickets': [call('first', 0), call('second', 1), call('third', 2)] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Search Tickets');

		expect(result.totalItems).toBe(3);
		expect(result.totalRuns).toBe(3);
		expect(result.outputs[0].totalItems).toBe(3);
		expect(String(result.outputs[0].items[0])).toContain('"first"');
		expect(String(result.outputs[0].items[2])).toContain('"third"');
	});

	it('names the call an item came from when it read several', async () => {
		const call = (executionIndex: number) =>
			({
				startTime: 1000,
				executionTime: 5,
				executionIndex,
				executionStatus: 'success',
				source: [],
				data: { ai_tool: [[{ json: { n: executionIndex } }]] },
			}) as ITaskData;
		const execution = asExecution(
			makeExecution({ status: 'success', runData: { Calculator: [call(0), call(1)] } }),
		);

		const result = await extractNodeOutput(execution, 'Calculator');

		expect(String(result.outputs[0].items[0])).toContain('node:Calculator[call 1][0][0]');
		expect(String(result.outputs[0].items[1])).toContain('node:Calculator[call 2][0][1]');
	});

	it('keeps a node in the main graph on its last run', async () => {
		// A node inside a loop records one run for each iteration. Merging those
		// would change what every existing caller gets.
		const iteration = (value: string, executionIndex: number) =>
			({
				startTime: 1000,
				executionTime: 5,
				executionIndex,
				executionStatus: 'success',
				source: [],
				data: { main: [[{ json: { value } }]] },
			}) as ITaskData;
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Set Node': [iteration('early', 0), iteration('late', 1)] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Set Node');

		expect(result.totalItems).toBe(1);
		expect(String(result.outputs[0].items[0])).toContain('"late"');
		// The caller still learns the node ran more than once.
		expect(result.totalRuns).toBe(2);
	});

	// A failed run records no data at all: `createTaskData` never sets it, and
	// only a rewired tool gets it filled on the error path. So "no main output"
	// does not mean "is a sub-node" — a node that failed on the last iteration
	// of a loop looks the same, and merging its earlier iterations would report
	// stale output for the run the caller is asking about.
	it('keeps a failed node in the main graph on its last run', async () => {
		const iteration = (value: string, executionIndex: number) =>
			({
				startTime: 1000,
				executionTime: 5,
				executionIndex,
				executionStatus: 'success',
				source: [],
				data: { main: [[{ json: { value } }]] },
			}) as ITaskData;
		const failed = {
			startTime: 1000,
			executionTime: 5,
			executionIndex: 2,
			executionStatus: 'error',
			source: [],
			error: { message: 'boom' },
		} as unknown as ITaskData;
		const execution = asExecution(
			makeExecution({
				status: 'error',
				runData: { 'Set Node': [iteration('early', 0), iteration('late', 1), failed] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Set Node');

		expect(result.totalItems).toBe(0);
		expect(result.outputs).toEqual([]);
		// The caller still learns the node ran three times.
		expect(result.totalRuns).toBe(3);
	});

	// A sub-node call that throws records no data either, so the last run cannot
	// be the only thing consulted: the calls that did return are the answer to
	// "what did this tool do before it failed".
	it('still reads the earlier calls when a sub-node fails on its last', async () => {
		const call = (response: string, executionIndex: number) =>
			({
				startTime: 1000,
				executionTime: 5,
				executionIndex,
				executionStatus: 'success',
				source: [],
				data: { ai_tool: [[{ json: { response } }]] },
			}) as ITaskData;
		const failed = {
			startTime: 1000,
			executionTime: 5,
			executionIndex: 2,
			executionStatus: 'error',
			source: [],
			error: { message: 'rate limited' },
		} as unknown as ITaskData;
		const execution = asExecution(
			makeExecution({
				status: 'error',
				runData: { 'Search Tickets': [call('first', 0), call('second', 1), failed] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Search Tickets');

		expect(result.totalItems).toBe(2);
		expect(result.totalRuns).toBe(3);
		expect(String(result.outputs[0].items[0])).toContain('"first"');
		expect(String(result.outputs[0].items[1])).toContain('"second"');
	});

	it('pages across the calls of a sub-node', async () => {
		const call = (executionIndex: number) =>
			({
				startTime: 1000,
				executionTime: 5,
				executionIndex,
				executionStatus: 'success',
				source: [],
				data: { ai_tool: [[{ json: { n: executionIndex } }]] },
			}) as ITaskData;
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { Calculator: [call(0), call(1), call(2), call(3)] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Calculator', { startIndex: 2, maxItems: 1 });

		expect(result.returned).toEqual({ from: 2, to: 3 });
		expect(result.outputs[0].items).toHaveLength(1);
		expect(String(result.outputs[0].items[0])).toContain('"n": 2');
	});

	it('prefers the main output when a node has both', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: {
					'Set Node': [
						{
							startTime: 1000,
							executionTime: 500,
							executionIndex: 0,
							executionStatus: 'success',
							source: [],
							data: {
								main: [[{ json: { real: true } }]],
								ai_tool: [[{ json: { ignored: true } }]],
							},
						} as ITaskData,
					],
				},
			}),
		);

		const result = await extractNodeOutput(execution, 'Set Node');

		expect(result.outputs[0].items[0]).toContain('"real": true');
		expect(result.outputs).toHaveLength(1);
	});

	it('supports startIndex pagination', async () => {
		const items = Array.from({ length: 25 }, (_, i) => ({ json: { id: i } }));
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Set Node': [makeTaskData(items.map((item) => item.json))] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Set Node', { startIndex: 10, maxItems: 5 });

		expect(result.totalItems).toBe(25);
		expect(result.outputs[0].items).toHaveLength(5);
		expect(result.returned).toEqual({ from: 10, to: 15 });
		// Items are wrapped in untrusted-data boundary tags
		expect(result.outputs[0].items[0]).toContain('<untrusted_data');
		expect(result.outputs[0].items[0]).toContain('"id": 10');
	});

	it('caps maxItems at 50', async () => {
		const items = Array.from({ length: 100 }, (_, i) => ({ json: { id: i } }));
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Set Node': [makeTaskData(items.map((item) => item.json))] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Set Node', { maxItems: 100 });

		expect(result.outputs[0].items).toHaveLength(50);
		expect(result.returned).toEqual({ from: 0, to: 50 });
	});

	it('truncates individual items exceeding 50K chars', async () => {
		const bigItem = { data: 'x'.repeat(60_000) };
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Big Node': [makeTaskData([bigItem])] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Big Node');

		expect(result.totalItems).toBe(1);
		expect(result.outputs[0].items).toHaveLength(1);
		// Items are wrapped in untrusted-data boundary tags after truncation
		const wrapped = result.outputs[0].items[0] as string;
		expect(wrapped).toContain('<untrusted_data');
		expect(wrapped).toContain('_truncatedItem');
		expect(wrapped).toContain('"originalLength"');
	});

	it('throws when node is not in execution data', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { 'Other Node': [makeTaskData([{ ok: true }])] },
			}),
		);

		await expect(extractNodeOutput(execution, 'Missing Node')).rejects.toThrow(
			'Node "Missing Node" not found in execution exec-1',
		);
	});

	it('returns empty slice when startIndex is beyond total items', async () => {
		const execution = asExecution(
			makeExecution({
				status: 'success',
				runData: { Node: [makeTaskData([{ id: 1 }])] },
			}),
		);

		const result = await extractNodeOutput(execution, 'Node', { startIndex: 100 });

		expect(result.totalItems).toBe(1);
		expect(result.outputs[0].items).toHaveLength(0);
		expect(result.returned).toEqual({ from: 100, to: 100 });
	});

	it('reports each output of a multi-output node separately, with the node type labels', async () => {
		const execution = mockMultiOutputRun([[{ text: '$TSLA' }], [{ text: 'plain' }]]);

		const result = await extractNodeOutput(execution, 'Filter', undefined, filterNodeTypes());

		expect(result.totalItems).toBe(2);
		expect(result.returned).toEqual({ from: 0, to: 2 });
		expect(result.outputs).toEqual([
			{
				index: 0,
				name: 'Kept',
				totalItems: 1,
				items: [expect.stringContaining('"text": "$TSLA"')],
			},
			{
				index: 1,
				name: 'Discarded',
				totalItems: 1,
				items: [expect.stringContaining('"text": "plain"')],
			},
		]);
	});

	it('lists empty and null outputs as empty, and omits names without node types', async () => {
		const execution = mockMultiOutputRun([[], null, [{ id: 1 }, { id: 2 }]]);

		const result = await extractNodeOutput(execution, 'Filter');

		expect(result.totalItems).toBe(2);
		expect(result.outputs).toEqual([
			{ index: 0, totalItems: 0, items: [] },
			{ index: 1, totalItems: 0, items: [] },
			{
				index: 2,
				totalItems: 2,
				items: [expect.stringContaining('"id": 1'), expect.stringContaining('"id": 2')],
			},
		]);
	});

	it('paginates across outputs as one sequence', async () => {
		const execution = mockMultiOutputRun([
			[{ id: 0 }, { id: 1 }],
			[{ id: 2 }, { id: 3 }],
		]);

		const result = await extractNodeOutput(execution, 'Filter', { startIndex: 1, maxItems: 2 });

		expect(result.returned).toEqual({ from: 1, to: 3 });
		expect(result.outputs[0].items).toEqual([expect.stringContaining('"id": 1')]);
		expect(result.outputs[1].items).toEqual([expect.stringContaining('"id": 2')]);
	});

	it.each<{
		name: string;
		node?: Partial<WorkflowNode>;
		description: Partial<INodeTypeDescription>;
		names: string[];
	}>([
		{
			name: 'prefers the displayName of a declared output over outputNames',
			description: {
				outputs: [
					{ type: NodeConnectionTypes.Main, displayName: 'Premium' },
					{ type: NodeConnectionTypes.Main, displayName: 'Fallback' },
				],
				outputNames: ['a', 'b'],
			},
			names: ['Premium', 'Fallback'],
		},
		{
			name: 'resolves an outputs expression to its display names',
			description: {
				outputs: "={{ [{ type: 'main', displayName: 'A' }, { type: 'main', displayName: 'B' }] }}",
			},
			names: ['A', 'B'],
		},
		{
			name: 'labels the outputs Success and Error when the node routes errors to an extra output',
			node: { onError: 'continueErrorOutput' },
			description: { outputs: [NodeConnectionTypes.Main] },
			names: ['Success', 'Error'],
		},
	])('$name', async ({ node, description, names }) => {
		const execution = mockMultiOutputRun([[{ id: 1 }], [{ id: 2 }]], { ...FILTER_NODE, ...node });

		const result = await extractNodeOutput(
			execution,
			'Filter',
			undefined,
			nodeTypesWith(description),
		);

		expect(result.outputs.map((output) => output.name)).toEqual(names);
	});

	it('returns index-only outputs when the node type is unknown', async () => {
		const execution = mockMultiOutputRun([[{ id: 1 }], [{ id: 2 }]], {
			name: 'Filter',
			type: 'n8n-nodes-community.missing',
		});
		const nodeTypes = mock<NodeTypesProxy>();
		nodeTypes.getByNameAndVersion.mockImplementation(() => {
			throw new Error('Unrecognized node type');
		});

		const result = await extractNodeOutput(execution, 'Filter', undefined, nodeTypes);

		expect(result.outputs).toEqual([
			{ index: 0, totalItems: 1, items: [expect.stringContaining('"id": 1')] },
			{ index: 1, totalItems: 1, items: [expect.stringContaining('"id": 2')] },
		]);
	});
});

function makeNode(name: string, type: string, parameters: INodeParameters = {}): INode {
	return {
		id: name,
		name,
		type,
		typeVersion: 1,
		position: [0, 0],
		parameters,
	};
}

/** Connect `from` → `to` on the `main` connection (output index 0 → input index 0). */
function connect(from: string, to: string): IConnections {
	return {
		[from]: { main: [[{ node: to, type: 'main', index: 0 }]] },
	};
}

// ---------------------------------------------------------------------------
// createDataTableAdapter – access control
// ---------------------------------------------------------------------------

vi.mock('@/permissions.ee/check-access', () => ({
	userHasScopes: vi.fn(),
}));

vi.mock('@n8n/backend-module-mcp-servers', () => ({
	CustomMcpServersGate: class {},
	McpServersService: class {},
	McpServerToolsService: class {},
}));

vi.mock('@n8n/backend-module-apps', () => ({
	AppsService: class {},
	AppSourceArchiveService: class {},
	AppBindingsService: class {},
	renderBindingTypes: vi.fn(() => '// Generated by n8n'),
}));

import type {
	AiBuilderTemporaryWorkflowRepository,
	User,
	CredentialsEntity,
	ExecutionRepository,
	IExecutionResponse,
	Project,
	ProjectRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
} from '@n8n/db';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	type CredentialsFinderService,
	type InstanceWriteAccessService,
	type RoleService,
	AiPreferenceScopeFullError,
	type AiPreferenceService,
	CredentialRestrictionsProviderProxy,
	ExecutionRedactionServiceProxy,
	RestrictedNodeTypesProviderProxy,
	WorkflowPublishGuardProxy,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { type DataTableRepository, type DataTableService } from '@n8n/backend-module-data-table';

import type { NodeJSON, WorkflowJSON } from '@n8n/workflow-sdk';
import {
	AppNamespaceTakenError,
	WorkflowEditorLockedError,
	WorkflowNotFoundError,
	WorkflowSaveConflictError,
} from '@n8n/instance-ai/errors';
import type { WorkflowService } from '@/workflows/workflow.service';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	InternalServerError,
	LockedError,
	NotFoundError,
	NotImplementedError,
	OperationalError,
	UserError,
	UnexpectedError,
} from '@n8n/errors';
import type { License } from '@/license';

import type { OutboundHttp } from '@n8n/backend-network';
import { ModuleRegistry } from '@n8n/backend-common';
import { EngineConfig } from '@n8n/config';
import type {
	InstanceAiBuilderDelegate,
	InstanceAiSkillService,
	OrchestrationContext,
} from '@n8n/instance-ai';

import { trace } from '@opentelemetry/api';
import { OtelTestProvider } from '@/modules/otel/__tests__/support/otel-test-provider';
import { InstanceAiAdapterService } from '../instance-ai.adapter.service';
import { InstanceAiBuilderDelegateAdapterService } from '../instance-ai-builder-delegate.adapter';
import { InstanceAiSkillsAdapterService } from '../instance-ai-skills.adapter';
import { SkillsGate, SkillSyncGate, WorkflowsInSkillsFlagGate } from '@/modules/skills';
import { mockInstance } from '@n8n/backend-test-utils';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';
import { WorkflowEngineDefaults } from '@/workflows/workflow-engine-defaults';

const engineV1Setup = { engineV2Available: false, newWorkflowEngine: 'v1' } as const;
import type { TemporaryWorkflowMarkers } from '../temporary-workflow-markers';
import { AgentsBuilderService } from '@/modules/agents/builder/agents-builder.service';
import type { AgentCredentialProvider } from '@/modules/agents/agent-credential-provider.contracts';
import { userHasScopes } from '@/permissions.ee/check-access';
import {
	AppBindingsService,
	AppsService,
	AppSourceArchiveService,
	renderBindingTypes,
} from '@n8n/backend-module-apps';

import {
	CustomMcpServersGate,
	McpServersService,
	McpServerToolsService,
} from '@n8n/backend-module-mcp-servers';
import { InstanceAiCustomMcpServersAdapterService } from '../instance-ai-custom-mcp-servers.adapter';

const mockedUserHasScopes = vi.mocked(userHasScopes);

function createNodeAdapterServiceForTests(
	nodes: Array<Record<string, unknown>>,
	options?: {
		nodeCatalogService?: Mocked<NodeCatalogService>;
		loadNodesAndCredentials?: Record<string, unknown>;
		credentialsService?: Record<string, unknown>;
		credentialsFinderService?: Record<string, unknown>;
		executeNodeService?: Record<string, unknown>;
	},
) {
	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;
	const nodeCatalogService =
		options?.nodeCatalogService ??
		mock<NodeCatalogService>({
			initialize: vi.fn().mockResolvedValue(undefined),
			getNodeTypeDefinition: vi.fn().mockResolvedValue({ content: 'node-def' }),
			getNodeDefinitionDirs: vi.fn().mockReturnValue([]),
		});
	const loadNodesAndCredentials = options?.loadNodesAndCredentials ?? {};

	const service = new InstanceAiAdapterService(
		{
			error: vi.fn(),
			warn: vi.fn(),
			scoped: vi.fn().mockReturnThis(),
		} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[0],
		globalConfigStub(),
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[2],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[3],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[4],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[5],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[6],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[7],
		(options?.credentialsService ?? {}) as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[8],
		(options?.credentialsFinderService ?? {}) as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[9],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[10],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[11],
		loadNodesAndCredentials as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[12],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[13],
		{ staticCacheDir: '/tmp', n8nFolder: '/tmp' } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[14],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[15],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[16],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[17],

		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[18],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[19],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[20],
		{
			isReadOnly: vi.fn().mockReturnValue(false),
		} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[21],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[22],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[23],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[24],
		{ isLicensed: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[25],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[26],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[27],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[28],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[29],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[30],
		mock<OutboundHttp>() as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[31],
		{ isEnabled: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[32],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[33],
		createMockCollaborationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[34],
		createMockWorkflowCreationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[35],
		nodeCatalogService,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		options?.executeNodeService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[43],
	);

	(
		service as unknown as {
			nodesCache: { promise: Promise<Array<Record<string, unknown>>>; expiresAt: number };
		}
	).nodesCache = {
		promise: Promise.resolve(nodes),
		expiresAt: Date.now() + 60_000,
	};

	const context = service.createContext(mockUser);

	return {
		service,
		mockUser,
		nodeService: context.nodeService,
		credentialService: context.credentialService,
		nodeCatalogService,
	};
}

describe('createContext models', () => {
	it('keeps the main and utility models on the context', () => {
		const { service, mockUser } = createNodeAdapterServiceForTests([]);
		const utilityModelId = 'anthropic/claude-haiku-5-5';

		const context = service.createContext(mockUser, {
			modelId: 'anthropic/claude-opus-5-5',
			utilityModelId,
		});

		expect(context.modelId).toBe('anthropic/claude-opus-5-5');
		expect(context.utilityModelId).toBe(utilityModelId);
	});

	it('leaves the utility model unset when none is resolved', () => {
		const { service, mockUser } = createNodeAdapterServiceForTests([]);

		const context = service.createContext(mockUser, { modelId: 'openai/gpt-6.1-sol' });

		expect(context).not.toHaveProperty('utilityModelId');
	});
});

describe('createContext node version changes gate', () => {
	it('puts an open gate on the context', () => {
		const { service, mockUser } = createNodeAdapterServiceForTests([]);

		const context = service.createContext(mockUser, { nodeVersionChangesEnabled: true });

		expect(context.nodeVersionChangesEnabled).toBe(true);
	});

	it('leaves a closed gate off the context', () => {
		const { service, mockUser } = createNodeAdapterServiceForTests([]);

		const context = service.createContext(mockUser, { nodeVersionChangesEnabled: false });

		expect(context).not.toHaveProperty('nodeVersionChangesEnabled');
	});

	it('puts on the context that the chat shows the list, and leaves it off otherwise', () => {
		const { service, mockUser } = createNodeAdapterServiceForTests([]);

		expect(
			service.createContext(mockUser, { nodeVersionChangesShownInChat: true })
				.nodeVersionChangesShownInChat,
		).toBe(true);
		expect(service.createContext(mockUser, {})).not.toHaveProperty('nodeVersionChangesShownInChat');
	});
});

describe('createContext engine setup', () => {
	it('puts the engine setup of the instance on the context', () => {
		const engineSetup = { engineV2Available: true, newWorkflowEngine: 'v2' } as const;
		const getSetup = vi
			.spyOn(WorkflowEngineDefaults.prototype, 'getSetup')
			.mockReturnValue(engineSetup);
		const { service, mockUser } = createNodeAdapterServiceForTests([]);

		const context = service.createContext(mockUser);

		expect(context.engineSetup).toEqual(engineSetup);
		getSetup.mockRestore();
	});
});

describe('executeNodeService adapter', () => {
	const executeRequest = {
		type: 'n8n-nodes-base.set',
		version: 3,
		config: { parameters: {} },
	};

	beforeEach(() => {
		mockedUserHasScopes.mockReset();
	});

	it('runs the node in the bound project after asserting create and execute scopes there', async () => {
		mockedUserHasScopes.mockResolvedValue(true);
		const executeNodeService = {
			run: vi.fn().mockResolvedValue({ status: 'success', output: [] }),
		};
		const { service, mockUser } = createNodeAdapterServiceForTests([], { executeNodeService });

		const context = service.createContext(mockUser, { projectId: 'team-project-1' });
		await context.executeNodeService?.execute(executeRequest);

		expect(mockedUserHasScopes).toHaveBeenCalledWith(
			mockUser,
			['workflow:create', 'workflow:execute'],
			false,
			{ projectId: 'team-project-1' },
		);
		expect(executeNodeService.run).toHaveBeenCalledWith(
			mockUser,
			expect.objectContaining({ projectId: 'team-project-1' }),
		);
	});

	it('runs the node inside the request scope of the turn', async () => {
		mockedUserHasScopes.mockResolvedValue(true);
		let inScope = false;
		const executeNodeService = {
			run: vi.fn().mockImplementation(async () => {
				expect(inScope).toBe(true);
				return { status: 'success', output: [] };
			}),
		};
		const { service, mockUser } = createNodeAdapterServiceForTests([], { executeNodeService });

		const context = service.createContext(mockUser, {
			projectId: 'team-project-1',
			runNodeRequests: async (work) => {
				inScope = true;
				try {
					return await work();
				} finally {
					inScope = false;
				}
			},
		});
		await context.executeNodeService?.execute(executeRequest);

		expect(executeNodeService.run).toHaveBeenCalledTimes(1);
	});

	it('does not run when the user lacks the required scopes in the bound project', async () => {
		mockedUserHasScopes.mockResolvedValue(false);
		const executeNodeService = { run: vi.fn() };
		const { service, mockUser } = createNodeAdapterServiceForTests([], { executeNodeService });

		const context = service.createContext(mockUser, { projectId: 'team-project-1' });

		await expect(context.executeNodeService?.execute(executeRequest)).rejects.toThrow(
			'required permissions',
		);
		expect(executeNodeService.run).not.toHaveBeenCalled();
	});

	describe('files', () => {
		const png = { id: 'filesystem-v2:a', data: 'filesystem-v2', mimeType: 'image/png' };
		const stored = { fileId: 'f-1', fileName: 'a.png', mimeType: 'image/png', sizeBytes: 3 };

		async function runWithFiles(allowSendingParameterValues: boolean, passedOn = false) {
			mockedUserHasScopes.mockResolvedValue(true);
			const executeNodeService = {
				run: vi.fn().mockResolvedValue({ status: 'success', output: [] }),
			};
			const { service, mockUser } = createNodeAdapterServiceForTests([], { executeNodeService });
			const context = service.createContext(mockUser, {
				projectId: 'team-project-1',
				allowSendingParameterValues,
			});
			// The host marks the conversation file of the input as passed on.
			const storeOutputFile = vi
				.fn()
				.mockResolvedValue(passedOn ? { ...stored, passedOn: true } : stored);
			await context.executeNodeService?.execute({
				...executeRequest,
				input: [{ json: {}, binary: { data: png } }],
				storeOutputFile,
			});
			return { request: executeNodeService.run.mock.calls[0][1], storeOutputFile };
		}

		it('passes the input files and stores each output file one time', async () => {
			const { request, storeOutputFile } = await runWithFiles(true);

			expect(request.input).toEqual([{ json: {}, binary: { data: png } }]);
			// The temporary workflow does not own the conversation files, so the run gets a grant.
			expect(request.binaryDataAccess).toEqual([png.id]);
			const result = await request.storeOutputFiles([
				{ json: {}, binary: { data: png } },
				{ json: {}, binary: { copy: png } },
			]);
			expect(storeOutputFile).toHaveBeenCalledTimes(1);
			expect(result).toMatchObject({ files: [stored] });
			expect(result.fileIdOf(png)).toBe('f-1');
			expect(result.fileIdOf({ ...png, id: 'filesystem-v2:other' })).toBeUndefined();
		});

		it('does not list an input file that the node passes on, but names it on its item', async () => {
			const { request } = await runWithFiles(true, true);

			const result = await request.storeOutputFiles([{ json: {}, binary: { data: png } }]);
			expect(result).not.toHaveProperty('files');
			expect(result.fileIdOf(png)).toBe('f-1');
		});

		it('names an input file that the node passes on after the file cap is full', async () => {
			const { request, storeOutputFile } = await runWithFiles(true);
			storeOutputFile.mockImplementation(async (binary: { id: string }) =>
				binary.id === png.id
					? { ...stored, passedOn: true }
					: { ...stored, fileId: `new-${binary.id}` },
			);
			const outputs = Array.from({ length: 10 }, (_, i) => ({
				json: {},
				binary: { data: { ...png, id: `filesystem-v2:out-${i}` } },
			}));

			const result = await request.storeOutputFiles([
				...outputs,
				{ json: {}, binary: { data: png } },
			]);
			expect(result.files).toHaveLength(10);
			expect(result).not.toHaveProperty('skippedFiles');
			expect(result.fileIdOf(png)).toBe('f-1');
		});

		it('stores no output files when the privacy setting hides the output', async () => {
			const { request } = await runWithFiles(false);

			expect(request).not.toHaveProperty('storeOutputFiles');
		});
	});
});

function createNodeAdapterForTests(
	nodes: Array<Record<string, unknown>>,
	nodeCatalogService?: Mocked<NodeCatalogService>,
) {
	return createNodeAdapterServiceForTests(nodes, { nodeCatalogService }).nodeService;
}

// ---------------------------------------------------------------------------
// Web-search provider selection
// ---------------------------------------------------------------------------

import { braveSearch, searxngSearch } from '@n8n/ai-utilities';

describe('web-search provider selection', () => {
	type SearchFn = (query: string, options?: Record<string, unknown>) => Promise<unknown>;
	type ProxyConfig = { apiUrl: string; getAuthHeaders: () => Promise<Record<string, string>> };

	/** `buildSearchMethod` is private, but the precedence it encodes is exactly what
	 *  the `INSTANCE_AI_BRAVE_SEARCH_API_KEY` wiring relies on — assert it directly. */
	function buildSearch(args: {
		apiKey?: string;
		searxngUrl?: string;
		proxyConfig?: ProxyConfig;
	}): SearchFn | undefined {
		const { service } = createNodeAdapterServiceForTests([]);
		const cache = { get: vi.fn().mockReturnValue(undefined), set: vi.fn() };
		const withPrivate = service as unknown as {
			buildSearchMethod: (
				apiKey: string,
				searxngUrl: string,
				cache: unknown,
				proxyConfig?: ProxyConfig,
				userId?: string,
			) => SearchFn | undefined;
		};
		return withPrivate.buildSearchMethod.call(
			service,
			args.apiKey ?? '',
			args.searxngUrl ?? '',
			cache,
			args.proxyConfig,
			'user-1',
		);
	}

	beforeEach(() => {
		vi.mocked(braveSearch).mockReset().mockResolvedValue({ query: 'q', results: [] });
		vi.mocked(searxngSearch).mockReset().mockResolvedValue({ query: 'q', results: [] });
	});

	it('has no search method when neither a Brave key nor a SearXNG URL is set', () => {
		// The adapter then serves `{ query, results: [] }`, which the agent cannot
		// distinguish from "nothing found" — hence the key in the eval lanes.
		expect(buildSearch({})).toBeUndefined();
	});

	it('searches Brave with the configured key', async () => {
		await buildSearch({ apiKey: 'BSA-key' })!('quakes', { maxResults: 3 });

		expect(braveSearch).toHaveBeenCalledWith(
			'BSA-key',
			'quakes',
			expect.objectContaining({ maxResults: 3 }),
			expect.any(Function),
		);
		expect(searxngSearch).not.toHaveBeenCalled();
	});

	it('routes through the AI-service proxy in preference to a configured key', async () => {
		const proxyConfig: ProxyConfig = {
			apiUrl: 'https://proxy.example.com/brave-search',
			getAuthHeaders: async () => ({}),
		};

		await buildSearch({ apiKey: 'BSA-key', proxyConfig })!('quakes');

		expect(braveSearch).toHaveBeenCalledWith(
			'',
			'quakes',
			expect.objectContaining({ proxyConfig }),
		);
	});

	it('falls back to SearXNG when only a URL is set', async () => {
		await buildSearch({ searxngUrl: 'http://searxng:8080' })!('quakes');

		expect(searxngSearch).toHaveBeenCalledWith(
			'http://searxng:8080',
			'quakes',
			expect.anything(),
			expect.any(Function),
		);
		expect(braveSearch).not.toHaveBeenCalled();
	});
});

describe('createNodeAdapter', () => {
	describe('module-gated node types', () => {
		const gatedNodes = [
			{
				name: 'n8n-nodes-base.messageAnAgent',
				displayName: 'Message an Agent',
				description: 'Send a message to a n8n agent',
				group: ['transform'],
				version: 3.1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
			},
			{
				name: 'n8n-nodes-base.set',
				displayName: 'Edit Fields',
				description: 'Set values',
				group: ['input'],
				version: 3,
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
			},
		];

		let activeModules: string[];

		// Create the adapter before turning modules on: an active agents module also makes
		// `createContext` wire the Agent Builder delegate, which these tests do not need.
		const createAdapter = (modules: string[]) => {
			const adapter = createNodeAdapterForTests(gatedNodes);
			activeModules = modules;
			return adapter;
		};

		beforeEach(() => {
			activeModules = [];
			const moduleRegistry = Container.get(ModuleRegistry);
			vi.spyOn(moduleRegistry, 'isActive').mockImplementation((moduleName) =>
				activeModules.includes(moduleName),
			);
			moduleRegistry.settings.delete('agents');
		});

		afterEach(() => {
			Container.get(ModuleRegistry).settings.delete('agents');
			vi.restoreAllMocks();
		});

		it('leaves Gateway credits actions out of node discovery but resolves saved ones', async () => {
			const action = {
				...gatedNodes[1],
				name: '@n8n/mcp-registry.n8nConnectReadWebPage',
				displayName: 'Read web page',
				gatewayAction: 'active' as const,
			};
			const { nodeService } = createNodeAdapterServiceForTests([action]);

			expect(await nodeService.listSearchable()).toEqual([]);
			expect(await nodeService.listAvailable()).toEqual([]);
			expect(await nodeService.getDescription(action.name)).toMatchObject({
				displayName: action.displayName,
			});
		});

		const blockedBy = (name: string, scope: 'instance' | 'project') => ({
			kind: 'node-type-unavailable',
			checkId: 'node-type-availability',
			message: `Node type "${name}" is blocked by ${scope === 'instance' ? 'an instance' : 'a project'} policy`,
			subject: name,
			subjectType: 'nodeType',
			scope,
			projectId: 'project-1',
			optInAvailable: false,
		});

		it('keeps project restrictions out of the shared node catalog', async () => {
			const { service, mockUser } = createNodeAdapterServiceForTests(gatedNodes);
			const restricted = service.createContext(mockUser, { projectId: 'restricted' }).nodeService;
			const open = service.createContext(mockUser, { projectId: 'open' }).nodeService;
			activeModules = ['agents'];
			const violation = blockedBy('n8n-nodes-base.set', 'project');
			const reason = violation.message;
			vi.spyOn(
				Container.get(RestrictedNodeTypesProviderProxy),
				'getNodeTypeRestrictions',
			).mockImplementation(async (projectId, names) =>
				projectId === 'restricted' && names.includes('n8n-nodes-base.set')
					? new Map([['n8n-nodes-base.set', violation]])
					: new Map(),
			);

			expect((await restricted.listSearchable()).map((n) => n.name)).toEqual([
				'n8n-nodes-base.messageAnAgent',
			]);
			expect((await restricted.listAvailable()).map((n) => n.name)).toEqual([
				'n8n-nodes-base.messageAnAgent',
			]);
			expect((await restricted.getDescription('n8n-nodes-base.set')).unavailable).toBe(reason);
			expect((await restricted.getNodeTypeDefinition?.('n8n-nodes-base.set'))?.unavailable).toBe(
				reason,
			);
			expect((await open.listSearchable()).map((n) => n.name)).toContain('n8n-nodes-base.set');
		});

		it('reports each policy restriction once, with its violation, and omits nodes from disabled modules', async () => {
			const { nodeService } = createNodeAdapterServiceForTests([
				...gatedNodes,
				{ ...gatedNodes[1], version: 2 },
			]);
			const violation = blockedBy('n8n-nodes-base.set', 'project');
			vi.spyOn(
				Container.get(RestrictedNodeTypesProviderProxy),
				'getNodeTypeRestrictions',
			).mockResolvedValue(
				new Map([
					['n8n-nodes-base.set', violation],
					['n8n-nodes-base.messageAnAgent', blockedBy('n8n-nodes-base.messageAnAgent', 'instance')],
				]),
			);

			expect(await nodeService.listRestrictedNodes?.()).toEqual([
				{ name: 'n8n-nodes-base.set', displayName: 'Edit Fields', violation },
			]);
		});

		// Discovery never offers an action, so a block on it must not show as a restricted node.
		it('omits blocked Gateway credits actions from restricted nodes', async () => {
			const action = {
				...gatedNodes[1],
				name: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
				displayName: 'Search the web',
				gatewayAction: 'active' as const,
			};
			const { nodeService } = createNodeAdapterServiceForTests([...gatedNodes, action]);
			vi.spyOn(
				Container.get(RestrictedNodeTypesProviderProxy),
				'getNodeTypeRestrictions',
			).mockResolvedValue(
				new Map([
					['n8n-nodes-base.set', blockedBy('n8n-nodes-base.set', 'project')],
					[action.name, blockedBy(action.name, 'instance')],
				]),
			);

			expect((await nodeService.listRestrictedNodes?.())?.map((n) => n.name)).toEqual([
				'n8n-nodes-base.set',
			]);
		});

		it('keeps node search working when the policy read fails, and reads again next time', async () => {
			const { service, mockUser } = createNodeAdapterServiceForTests(gatedNodes);
			const nodeService = service.createContext(mockUser, { projectId: 'restricted' }).nodeService;
			activeModules = ['agents'];
			vi.spyOn(Container.get(RestrictedNodeTypesProviderProxy), 'getNodeTypeRestrictions')
				.mockRejectedValueOnce(new Error('policy read failed'))
				.mockResolvedValue(
					new Map([['n8n-nodes-base.set', blockedBy('n8n-nodes-base.set', 'project')]]),
				);

			expect((await nodeService.listSearchable()).map((n) => n.name)).toContain(
				'n8n-nodes-base.set',
			);
			expect((await nodeService.listSearchable()).map((n) => n.name)).not.toContain(
				'n8n-nodes-base.set',
			);
		});

		it('offers Message an Agent while agents are enabled', async () => {
			const adapter = createAdapter(['agents']);

			const searchable = await adapter.listSearchable();
			const available = await adapter.listAvailable();

			expect(searchable.map((n) => n.name)).toContain('n8n-nodes-base.messageAnAgent');
			expect(available.map((n) => n.name)).toContain('n8n-nodes-base.messageAnAgent');
			expect((await adapter.getDescription('n8n-nodes-base.messageAnAgent')).unavailable).toBe(
				undefined,
			);
		});

		it('leaves Message an Agent out of discovery while the agents module is inactive', async () => {
			const adapter = createAdapter([]);

			const searchable = await adapter.listSearchable();
			const available = await adapter.listAvailable();

			expect(searchable.map((n) => n.name)).toEqual(['n8n-nodes-base.set']);
			expect(available.map((n) => n.name)).toEqual(['n8n-nodes-base.set']);
		});

		it('names the module to enable when the agents module is inactive', async () => {
			const adapter = createAdapter([]);

			const description = await adapter.getDescription('n8n-nodes-base.messageAnAgent');

			expect(description.unavailable).toMatch(/The "agents" module is disabled on this instance\./);
		});

		it('says why Message an Agent is unavailable when an admin has turned agents off', async () => {
			Container.get(ModuleRegistry).settings.set('agents', { enabled: false });
			const adapter = createAdapter(['agents']);

			const description = await adapter.getDescription('n8n-nodes-base.messageAnAgent');
			const definition = await adapter.getNodeTypeDefinition?.('n8n-nodes-base.messageAnAgent');

			expect(description.unavailable).toMatch(
				/An admin turned "agents" off in the instance settings\./,
			);
			expect(definition).toEqual(
				expect.objectContaining({
					content: 'node-def',
					unavailable: expect.stringMatching(/An admin turned "agents" off/),
				}),
			);
		});
	});

	it('offers the default version, not the latest, when no version is requested', async () => {
		const adapter = createNodeAdapterForTests([
			{
				name: 'n8n-nodes-base.optInNode',
				displayName: 'Opt-in Node',
				description: 'Ships a newer opt-in version',
				group: ['transform'],
				version: 1,
				defaultVersion: 3.1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [{ displayName: 'Agent', name: 'v1Only', type: 'string', default: '' }],
			},
			{
				name: 'n8n-nodes-base.optInNode',
				displayName: 'Opt-in Node',
				description: 'Ships a newer opt-in version',
				group: ['transform'],
				version: [2, 3, 3.1, 4],
				defaultVersion: 3.1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
			},
		]);

		const description = await adapter.getDescription('n8n-nodes-base.optInNode');
		const available = await adapter.listAvailable();
		const [searchable] = await adapter.listSearchable();

		expect(description.version).toBe(3.1);
		expect(description.properties).toEqual([]);
		expect(available.map((n) => n.version)).toEqual([1, 3.1]);
		expect(searchable.defaultVersion).toBe(3.1);
	});

	it('reports a requested version that is newer than the default version', async () => {
		const adapter = createNodeAdapterForTests([
			{
				name: 'n8n-nodes-base.optInNode',
				displayName: 'Opt-in Node',
				description: 'Ships a newer opt-in version',
				group: ['transform'],
				version: [2, 3, 3.1, 4],
				defaultVersion: 3.1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
			},
		]);

		const description = await adapter.getDescription('n8n-nodes-base.optInNode', 4);

		expect(description.version).toBe(4);
	});

	it('preserves credential displayOptions in getDescription()', async () => {
		const adapter = createNodeAdapterForTests([
			{
				name: 'n8n-nodes-base.webhook',
				displayName: 'Webhook',
				description: 'Starts the workflow when a webhook is called',
				group: ['trigger'],
				version: [1, 2.1],
				properties: [],
				credentials: [
					{
						name: 'httpBasicAuth',
						required: true,
						displayOptions: {
							show: {
								authentication: ['basicAuth'],
							},
						},
					},
				],
				inputs: [],
				outputs: [],
				webhooks: [{}],
			},
		]);

		const result = await adapter.getDescription('n8n-nodes-base.webhook', 2.1);

		expect(result.credentials).toEqual([
			{
				name: 'httpBasicAuth',
				required: true,
				displayOptions: {
					show: {
						authentication: ['basicAuth'],
					},
				},
			},
		]);
	});

	it('delegates type definitions to NodeCatalogService', async () => {
		const nodeCatalogService = mock<NodeCatalogService>({
			initialize: vi.fn().mockResolvedValue(undefined),
			getNodeTypeDefinition: vi.fn().mockResolvedValue({
				content: 'community-node-def',
				version: '1',
				builderHint: 'Use this for email.',
			}),
			getNodeDefinitionDirs: vi.fn().mockReturnValue([]),
		});
		const adapter = createNodeAdapterForTests([], nodeCatalogService);

		const result = await adapter.getNodeTypeDefinition?.('n8n-nodes-resend.resend', {
			version: '1',
		});

		expect(nodeCatalogService.initialize).toHaveBeenCalled();
		expect(nodeCatalogService.getNodeTypeDefinition).toHaveBeenCalledWith({
			nodeId: 'n8n-nodes-resend.resend',
			version: '1',
		});
		expect(result).toEqual({
			content: 'community-node-def',
			version: '1',
			builderHint: 'Use this for email.',
		});
	});

	it('preserves bare MCP registry slug compatibility for type definitions', async () => {
		const nodeCatalogService = mock<NodeCatalogService>({
			initialize: vi.fn().mockResolvedValue(undefined),
			getNodeTypeDefinition: vi
				.fn()
				.mockResolvedValueOnce({
					content: '',
					error: "Node type 'notion' not found. Use search_nodes to find the correct node ID.",
				})
				.mockResolvedValueOnce({ content: 'registry-node-def' }),
			getNodeDefinitionDirs: vi.fn().mockReturnValue([]),
		});
		const adapter = createNodeAdapterForTests([], nodeCatalogService);

		const result = await adapter.getNodeTypeDefinition?.('notion');

		expect(nodeCatalogService.getNodeTypeDefinition).toHaveBeenNthCalledWith(1, {
			nodeId: 'notion',
		});
		expect(nodeCatalogService.getNodeTypeDefinition).toHaveBeenNthCalledWith(2, {
			nodeId: '@n8n/mcp-registry.notion',
		});
		expect(result).toEqual({ content: 'registry-node-def' });
	});

	it('clears the node description cache when node types reload', async () => {
		let postProcessor: (() => Promise<void>) | undefined;
		const { service } = createNodeAdapterServiceForTests([], {
			loadNodesAndCredentials: {
				addPostProcessor: vi.fn().mockImplementation((callback: () => Promise<void>) => {
					postProcessor = callback;
				}),
			},
		});

		expect(postProcessor).toBeDefined();
		expect(
			(
				service as unknown as {
					nodesCache: unknown;
				}
			).nodesCache,
		).not.toBeNull();

		await postProcessor!();

		expect(
			(
				service as unknown as {
					nodesCache: unknown;
				}
			).nodesCache,
		).toBeNull();
	});

	describe('getResolvedNodeInputs expression isolate lifecycle', () => {
		// Dynamic `inputs` are resolved via workflow.expression, which under
		// N8N_EXPRESSION_ENGINE=vm needs a V8 isolate acquired for the transient
		// workflow first. Without it the VM bridge throws "No bridge acquired" and
		// getNodeInputs silently returns []. These spies pin the acquire/release.
		let acquireSpy: MockInstance;
		let releaseSpy: MockInstance;

		beforeEach(() => {
			acquireSpy = vi.spyOn(Expression.prototype, 'acquireIsolate').mockResolvedValue(true);
			releaseSpy = vi.spyOn(Expression.prototype, 'releaseIsolate').mockResolvedValue(undefined);
		});

		it('acquires and releases the isolate around dynamic input resolution', async () => {
			const { service, nodeService } = createNodeAdapterServiceForTests([]);
			(service as unknown as { nodeTypes: Pick<NodeTypesProxy, 'getByNameAndVersion'> }).nodeTypes =
				{
					getByNameAndVersion: vi
						.fn()
						.mockReturnValue({ description: { inputs: ['main'], properties: [] } }),
				} as unknown as NodeTypesProxy;

			const workflowJson = {
				nodes: [
					{
						id: 'agent',
						name: 'Agent',
						type: '@n8n/n8n-nodes-langchain.agent',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			} as unknown as WorkflowJSON;

			const inputs = await nodeService.getResolvedNodeInputs!(workflowJson, 'Agent');

			expect(inputs).toEqual(['main']);
			expect(acquireSpy).toHaveBeenCalledTimes(1);
			expect(releaseSpy).toHaveBeenCalledTimes(1);
			expect(acquireSpy.mock.invocationCallOrder[0]).toBeLessThan(
				releaseSpy.mock.invocationCallOrder[0],
			);
		});
	});
});

function createDataTableAdapterForTests(overrides?: {
	branchReadOnly?: boolean;
	projectId?: string;
	threadId?: string;
	customMcpServersEnabled?: boolean;
}) {
	const mockProjectRepository = {
		getPersonalProjectForUserOrFail: vi.fn().mockResolvedValue({ id: 'personal-project-id' }),
	};

	const mockDataTableService = {
		getManyAndCount: vi.fn().mockResolvedValue({ data: [], count: 0 }),
		createDataTable: vi.fn().mockResolvedValue({
			id: 'dt-new',
			name: 'New Table',
			columns: [],
			createdAt: new Date('2026-01-01'),
			updatedAt: new Date('2026-01-01'),
		}),
		deleteDataTable: vi.fn().mockResolvedValue(undefined),
		getColumns: vi.fn().mockResolvedValue([]),
	};

	const mockDataTableRepository = {
		findOneBy: vi
			.fn()
			.mockResolvedValue({ id: 'dt-1', name: 'Orders', projectId: 'team-project-id' }),
	};

	const mockInstanceWriteAccess = {
		isReadOnly: vi.fn().mockReturnValue(overrides?.branchReadOnly ?? false),
	};

	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	// Construct the service with only the dependencies we need, casting the rest
	const service = new InstanceAiAdapterService(
		{ error: vi.fn(), scoped: vi.fn().mockReturnThis() } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[0],
		globalConfigStub(),
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[2],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[3],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[4],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[5],
		mockProjectRepository as unknown as ProjectRepository,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[7],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[8],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[9],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[10],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[11],
		{
			collectTypes: vi.fn().mockResolvedValue({ nodes: [], credentials: [] }),
		} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[12],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[13],
		{ n8nFolder: '/tmp' } as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[14],
		mockDataTableService as unknown as DataTableService,
		mockDataTableRepository as unknown as DataTableRepository,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[17],

		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[18],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[19],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[20],
		mockInstanceWriteAccess as unknown as InstanceWriteAccessService,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[22],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[23],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[24],
		{ isLicensed: vi.fn().mockReturnValue(false) } as unknown as License,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[26],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[27],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[28],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[29],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[30],
		mock<OutboundHttp>() as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[31],
		{ isEnabled: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[32],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[33],
		createMockCollaborationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[34],
		createMockWorkflowCreationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[35],
	);

	const context = service.createContext(mockUser, {
		projectId: overrides?.projectId,
		threadId: overrides?.threadId,
		customMcpServersEnabled: overrides?.customMcpServersEnabled,
	});
	const adapter = context.dataTableService;

	return {
		adapter,
		context,
		mockProjectRepository,
		mockDataTableService,
		mockDataTableRepository,
		mockInstanceWriteAccess,
		mockUser,
	};
}

describe('createDataTableAdapter', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedUserHasScopes.mockResolvedValue(true);
	});

	describe('resolveProjectId', () => {
		it('falls back to personal project when no projectId provided', async () => {
			const { adapter, mockProjectRepository } = createDataTableAdapterForTests();

			await adapter.list();

			expect(mockProjectRepository.getPersonalProjectForUserOrFail).toHaveBeenCalledWith('user-1');
		});

		it('uses provided projectId when given', async () => {
			const { adapter, mockProjectRepository, mockDataTableService } =
				createDataTableAdapterForTests();

			await adapter.list({ projectId: 'custom-project-id' });

			expect(mockProjectRepository.getPersonalProjectForUserOrFail).not.toHaveBeenCalled();
			expect(mockDataTableService.getManyAndCount).toHaveBeenCalledWith(
				expect.objectContaining({ filter: { projectId: 'custom-project-id' } }),
			);
		});

		it('rejects when user lacks required scope in project', async () => {
			mockedUserHasScopes.mockResolvedValue(false);
			const { adapter } = createDataTableAdapterForTests();

			await expect(adapter.list()).rejects.toThrow(
				'User does not have the required permissions in this project',
			);
		});
	});

	describe('resolveProjectIdForTable', () => {
		it('allows operation when user has required scope for the data table', async () => {
			const { adapter, mockDataTableService } = createDataTableAdapterForTests();

			const result = await adapter.getSchema('dt-1');

			expect(mockedUserHasScopes).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'user-1' }),
				['dataTable:read'],
				false,
				{ dataTableId: 'dt-1' },
			);
			expect(mockDataTableService.getColumns).toHaveBeenCalledWith('dt-1', 'team-project-id');
			expect(result).toEqual([]);
		});

		it('rejects when user lacks required scope for the data table', async () => {
			mockedUserHasScopes.mockResolvedValue(false);
			const { adapter } = createDataTableAdapterForTests();

			await expect(adapter.getSchema('dt-1')).rejects.toThrow('Data table "dt-1" not found');
		});

		it('rejects a table it cannot find with a user error', async () => {
			mockedUserHasScopes.mockResolvedValue(false);
			const { adapter } = createDataTableAdapterForTests();

			await expect(adapter.resolveTableReference?.('dt-1')).rejects.toThrow(UserError);
		});

		it('resolves table references with the requested permission scope', async () => {
			const { adapter } = createDataTableAdapterForTests();

			const result = await adapter.resolveTableReference?.('dt-1', { permission: 'readRow' });

			expect(mockedUserHasScopes).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'user-1' }),
				['dataTable:readRow'],
				false,
				{ dataTableId: 'dt-1' },
			);
			expect(result).toEqual({
				id: 'dt-1',
				name: 'Orders',
				projectId: 'team-project-id',
			});
		});
	});

	describe('mutation result metadata', () => {
		it('insertRows returns dataTableId, tableName, and projectId', async () => {
			const { adapter, mockDataTableService } = createDataTableAdapterForTests();
			(mockDataTableService as unknown as Record<string, Mock>).insertRows = vi
				.fn()
				.mockResolvedValue(5);

			const result = await adapter.insertRows('dt-1', [{ col: 'val' }]);

			expect(result).toEqual({
				insertedCount: 5,
				dataTableId: 'dt-1',
				tableName: 'Orders',
				projectId: 'team-project-id',
			});
		});

		it('updateRows returns dataTableId, tableName, and projectId', async () => {
			const { adapter, mockDataTableService } = createDataTableAdapterForTests();
			(mockDataTableService as unknown as Record<string, Mock>).updateRows = vi
				.fn()
				.mockResolvedValue([{ id: 'row-1' }, { id: 'row-2' }]);

			const result = await adapter.updateRows(
				'dt-1',
				{ type: 'and', filters: [{ columnName: 'status', condition: 'eq', value: 'pending' }] },
				{ status: 'done' },
			);

			expect(result).toEqual({
				updatedCount: 2,
				dataTableId: 'dt-1',
				tableName: 'Orders',
				projectId: 'team-project-id',
			});
		});

		it('deleteRows returns dataTableId, tableName, and projectId', async () => {
			const { adapter, mockDataTableService } = createDataTableAdapterForTests();
			(mockDataTableService as unknown as Record<string, Mock>).deleteRows = vi
				.fn()
				.mockResolvedValue([{ id: 'row-1' }]);

			const result = await adapter.deleteRows('dt-1', {
				type: 'and',
				filters: [{ columnName: 'id', condition: 'eq', value: 'row-1' }],
			});

			expect(result).toEqual({
				deletedCount: 1,
				dataTableId: 'dt-1',
				tableName: 'Orders',
				projectId: 'team-project-id',
			});
		});
	});

	describe('instance read-only mode', () => {
		type DataTableAdapter = ReturnType<typeof createDataTableAdapterForTests>['adapter'];

		it('blocks write operations when instance is in read-only mode', async () => {
			const { adapter } = createDataTableAdapterForTests({ branchReadOnly: true });

			await expect(adapter.create('Test', [])).rejects.toThrow(
				'Cannot modify data tables on a protected instance',
			);
		});

		it.each([
			['delete', async (adapter: DataTableAdapter) => await adapter.delete('dt-1')],
			[
				'addColumn',
				async (adapter: DataTableAdapter) =>
					await adapter.addColumn('dt-1', { name: 'col', type: 'string' }),
			],
			[
				'deleteColumn',
				async (adapter: DataTableAdapter) => await adapter.deleteColumn('dt-1', 'col-1'),
			],
			[
				'renameColumn',
				async (adapter: DataTableAdapter) => await adapter.renameColumn('dt-1', 'col-1', 'renamed'),
			],
		])('blocks %s when instance is in read-only mode', async (_name, run) => {
			const { adapter } = createDataTableAdapterForTests({ branchReadOnly: true });

			await expect(run(adapter)).rejects.toThrow(
				'Cannot modify data tables on a protected instance',
			);
		});

		it('allows row writes when instance is in read-only mode', async () => {
			const { adapter, mockDataTableService } = createDataTableAdapterForTests({
				branchReadOnly: true,
			});
			const mocks = mockDataTableService as unknown as Record<string, Mock>;
			mocks.insertRows = vi.fn().mockResolvedValue(1);
			mocks.updateRows = vi.fn().mockResolvedValue([{ id: 'row-1' }]);
			mocks.deleteRows = vi.fn().mockResolvedValue([{ id: 'row-1' }]);
			const filter = {
				type: 'and' as const,
				filters: [{ columnName: 'id', condition: 'eq' as const, value: 'row-1' }],
			};

			await adapter.insertRows('dt-1', [{ col: 'val' }]);
			await adapter.updateRows('dt-1', filter, { col: 'new' });
			await adapter.deleteRows('dt-1', filter);

			expect(mocks.insertRows).toHaveBeenCalled();
			expect(mocks.updateRows).toHaveBeenCalled();
			expect(mocks.deleteRows).toHaveBeenCalled();
		});

		it('allows read operations when instance is in read-only mode', async () => {
			const { adapter } = createDataTableAdapterForTests({ branchReadOnly: true });

			// list is a read operation — should not throw
			const result = await adapter.list();

			expect(result).toEqual([]);
		});

		it('allows write operations when instance is not in read-only mode', async () => {
			const { adapter, mockDataTableService } = createDataTableAdapterForTests({
				branchReadOnly: false,
				projectId: 'team-project-id',
			});

			const result = await adapter.create('Test', []);

			expect(mockDataTableService.createDataTable).toHaveBeenCalled();
			expect(result).toEqual(expect.objectContaining({ id: 'dt-new', name: 'New Table' }));
		});
	});
});

// ---------------------------------------------------------------------------
// createWorkflowAdapter – project scoping
// ---------------------------------------------------------------------------

function createWorkflowAdapterForTests(overrides?: {
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	threadId?: string | null;
	// EOF Experiment cleanup
	setupPanelVariant?: 'control' | 'variant';
	namedVersionsLicensed?: boolean;
	foldersLicensed?: boolean;
	teamProjectsLicensed?: boolean;
	apiDisabledByLicense?: boolean;
	branchReadOnly?: boolean;
	sharingEnabled?: boolean;
	folderExploration?: boolean;
	// Builds the adapter without the folder subtree finder, as an instance that
	// runs an older module set would.
	omitFolderFinderService?: boolean;
	// Defaults to a bound project (every production run has one). Pass `null` to
	// simulate a run with no bound project.
	projectId?: string | null;
	// Mirrors `N8N_AI_ALLOW_SENDING_PARAMETER_VALUES`, which defaults to true in
	// production. Writes are blocked while it is off, so this harness defaults to on.
	allowSendingParameterValues?: boolean;
	// The effective value for the run, passed to `createContext`. Overrides the env value.
	runAllowSendingParameterValues?: boolean;
	// Mirrors `EXECUTIONS_TIMEOUT_MAX`, in seconds.
	maxExecutionTimeout?: number;
	temporaryWorkflowMarkers?: TemporaryWorkflowMarkers;
	executionRepository?: { findOne: Mock };
}) {
	const mockProjectRepository = {
		getPersonalProjectForUserOrFail: vi.fn().mockResolvedValue({ id: 'personal-project-id' }),
	};

	const savedWorkflow = {
		id: 'wf-new',
		name: 'Test Workflow',
		active: false,
		versionId: 'version-id',
		activeVersionId: null,
		isArchived: false,
		createdAt: new Date('2026-01-01'),
		updatedAt: new Date('2026-01-01'),
		nodes: [],
		connections: {},
	};

	const mockWorkflowRepository = {
		create: vi.fn().mockImplementation((data: Record<string, unknown>) => data),
		save: vi.fn().mockResolvedValue(savedWorkflow),
		update: vi.fn().mockResolvedValue(undefined),
		findOne: vi.fn().mockResolvedValue(savedWorkflow),
	};

	const mockWorkflowFinderService = {
		findWorkflowForUser: vi.fn().mockResolvedValue(savedWorkflow),
	};

	const mockSharedWorkflowRepository = {
		create: vi.fn().mockImplementation((data: Record<string, unknown>) => data),
		save: vi.fn().mockResolvedValue(undefined),
		findProjectIds: vi.fn().mockResolvedValue(['team-project-id']),
	};

	const mockAiBuilderTemporaryWorkflowRepository = {
		mark: vi.fn().mockResolvedValue(undefined),
		unmark: vi.fn().mockResolvedValue(undefined),
		existsForWorkflow: vi.fn().mockResolvedValue(false),
	};

	const mockWorkflowService = {
		getMany: vi.fn().mockResolvedValue({ workflows: [savedWorkflow], count: 1 }),
		archive: vi.fn().mockResolvedValue(savedWorkflow),
		unarchive: vi.fn().mockResolvedValue(savedWorkflow),
		activateWorkflow: vi.fn().mockResolvedValue({ activeVersionId: 'version-1' }),
		deactivateWorkflow: vi.fn().mockResolvedValue(savedWorkflow),
		update: vi.fn().mockResolvedValue(savedWorkflow),
	};
	const mockWorkflowHistoryService = {
		getVersion: vi.fn(),
		updateVersionForUser: vi.fn(),
	};
	const mockEnterpriseWorkflowService = {
		preventTampering: vi.fn(async (data: unknown) => data),
	};
	const mockTelemetry = { track: vi.fn() };
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	const discoveryActivity = mock<EventService>();
	// EOF Experiment cleanup
	const mockFolderRepository = {
		getFolderPathsToRoot: vi.fn().mockResolvedValue(new Map<string, string[]>()),
		getMany: vi.fn().mockResolvedValue([]),
		findManyByExactName: vi.fn().mockResolvedValue([]),
		findOneOrFailFolderInProject: vi.fn().mockRejectedValue(new Error('not found')),
	};
	const mockFolderFinderService = {
		findFolderFilterIdsWithoutAccessCheck: vi.fn().mockResolvedValue([]),
	};
	const mockProjectService = {
		getAccessibleProjects: vi.fn().mockResolvedValue([{ id: 'team-project-id' }, { id: 'p2' }]),
		getPersonalProject: vi.fn().mockResolvedValue({ id: 'personal-project-id' }),
	};
	const mockLogger = {
		error: vi.fn(),
		warn: vi.fn(),
		scoped: vi.fn(),
	};
	mockLogger.scoped.mockReturnValue(mockLogger);
	const mockCollaborationService = createMockCollaborationService();
	const mockWorkflowCreationService = createMockWorkflowCreationService();
	mockWorkflowCreationService.createWorkflow.mockResolvedValue(savedWorkflow);

	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	const service = new InstanceAiAdapterService(
		mockLogger as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[0],
		globalConfigStub({
			allowSendingParameterValues: overrides?.allowSendingParameterValues ?? true,
			maxExecutionTimeout: overrides?.maxExecutionTimeout,
		}),
		mockWorkflowService as unknown as WorkflowService,
		mockWorkflowFinderService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[3],
		mockWorkflowRepository as unknown as WorkflowRepository,
		mockSharedWorkflowRepository as unknown as SharedWorkflowRepository,
		mockProjectRepository as unknown as ProjectRepository,
		(overrides?.executionRepository ?? {}) as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[7],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[8],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[9],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[10],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[11],
		{
			collectTypes: vi.fn().mockResolvedValue({ nodes: [], credentials: [] }),
		} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[12],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[13],
		{ n8nFolder: '/tmp' } as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[14],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[15],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[16],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[17],

		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[18],
		mockProjectService as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[19],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[20],
		{
			isReadOnly: vi.fn().mockReturnValue(overrides?.branchReadOnly ?? false),
		} as unknown as InstanceWriteAccessService,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[22],
		mockWorkflowHistoryService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[23],
		mockEnterpriseWorkflowService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[24],
		{
			isLicensed: vi.fn().mockImplementation((feat: string) => {
				if (feat === 'feat:namedVersions') return overrides?.namedVersionsLicensed ?? false;
				if (feat === 'feat:folders') return overrides?.foldersLicensed ?? false;
				return false;
			}),
			isSharingEnabled: vi.fn().mockReturnValue(overrides?.sharingEnabled ?? false),
		} as unknown as License,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[26],
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users): replace discoveryActivity with {}; keep this constructor argument.
		discoveryActivity as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[27],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[28],
		mockTelemetry as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[29],
		mockAiBuilderTemporaryWorkflowRepository as unknown as AiBuilderTemporaryWorkflowRepository,
		mock<OutboundHttp>() as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[31],
		{ isEnabled: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[32],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[33],
		mockCollaborationService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[34],
		mockWorkflowCreationService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[35],
		undefined,
		undefined,
		undefined,
		undefined,
		mockFolderRepository as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[40],
		overrides?.omitFolderFinderService
			? undefined
			: (mockFolderFinderService as unknown as ConstructorParameters<
					typeof InstanceAiAdapterService
				>[41]),
		undefined,
		undefined,
		{
			isTeamProjectsLicensed: vi.fn().mockReturnValue(overrides?.teamProjectsLicensed ?? true),
			isAPIDisabled: vi.fn().mockReturnValue(overrides?.apiDisabledByLicense ?? false),
		} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[44],
	);

	const boundProjectId =
		overrides && 'projectId' in overrides ? (overrides.projectId ?? undefined) : 'team-project-id';
	const context = service.createContext(mockUser, {
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users): restore threadId: 'thread-1'.
		threadId: overrides?.threadId === null ? undefined : (overrides?.threadId ?? 'thread-1'),
		projectId: boundProjectId,
		folderExplorationEnabled: overrides?.folderExploration ?? false,
		setupPanelVariant: overrides?.setupPanelVariant,
		allowSendingParameterValues: overrides?.runAllowSendingParameterValues,
		temporaryWorkflowMarkers: overrides?.temporaryWorkflowMarkers,
	});
	const adapter = context.workflowService;

	return {
		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		discoveryActivity,
		// EOF Experiment cleanup
		adapter,
		context,
		savedWorkflow,
		mockProjectRepository,
		mockWorkflowRepository,
		mockWorkflowFinderService,
		mockSharedWorkflowRepository,
		mockAiBuilderTemporaryWorkflowRepository,
		mockWorkflowService,
		mockWorkflowHistoryService,
		mockEnterpriseWorkflowService,
		mockCollaborationService,
		mockWorkflowCreationService,
		mockTelemetry,
		mockFolderRepository,
		mockFolderFinderService,
		mockProjectService,
		mockLogger,
		mockUser,
	};
}

const minimalWorkflowJSON = {
	name: 'Test',
	nodes: [],
	connections: {},
} as unknown as WorkflowJSON;

describe('createWorkflowAdapter', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedUserHasScopes.mockResolvedValue(true);
	});

	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	it('records Assistant creation and modification, but not publishing', async () => {
		const { adapter, discoveryActivity, mockUser } = createWorkflowAdapterForTests();

		await adapter.createFromWorkflowJSON(minimalWorkflowJSON);
		expect(discoveryActivity.emit).toHaveBeenCalledWith('experiment-assistant-change-saved', {
			userId: mockUser.id,
			at: expect.any(Number),
		});

		await adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON);
		expect(discoveryActivity.emit).toHaveBeenCalledTimes(2);

		await adapter.publish('wf-new');
		expect(discoveryActivity.emit).toHaveBeenCalledTimes(2);
	});

	it('does not record writes without the thread context required by Builder events', async () => {
		const { adapter, discoveryActivity, mockTelemetry } = createWorkflowAdapterForTests({
			threadId: null,
		});

		await adapter.createFromWorkflowJSON(minimalWorkflowJSON);
		await adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON);

		expect(discoveryActivity.emit).not.toHaveBeenCalled();
		expect(mockTelemetry.track).not.toHaveBeenCalled();
	});

	it.each(['create', 'update'] as const)(
		'does not record a failed Builder %s',
		async (operation) => {
			const { adapter, discoveryActivity, mockWorkflowService, mockTelemetry } =
				createWorkflowAdapterForTests();
			mockWorkflowService.update.mockRejectedValueOnce(new Error('Save failed'));

			const result =
				operation === 'create'
					? adapter.createFromWorkflowJSON(minimalWorkflowJSON)
					: adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON);
			await expect(result).rejects.toThrow('Save failed');

			expect(discoveryActivity.emit).not.toHaveBeenCalled();
			expect(mockTelemetry.track).not.toHaveBeenCalled();
		},
	);

	it('records a successful save even when telemetry fails', async () => {
		const { adapter, discoveryActivity, mockTelemetry, mockUser } = createWorkflowAdapterForTests();
		mockTelemetry.track.mockImplementationOnce(() => {
			throw new Error('Telemetry unavailable');
		});

		await expect(adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON)).rejects.toThrow(
			'Telemetry unavailable',
		);
		expect(discoveryActivity.emit).toHaveBeenCalledWith('experiment-assistant-change-saved', {
			userId: mockUser.id,
			at: expect.any(Number),
		});
	});
	// EOF Experiment cleanup

	it('summarizes pinned data as node names and item counts, without payloads', async () => {
		const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests();
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
			id: 'wf-pins',
			pinData: {
				'Get Job Alert Emails': [{ json: { id: 'msg_1' } }, { json: { id: 'msg_2' } }],
				'Empty Pin': [],
			},
		});

		await expect(adapter.getPinnedDataSummary?.('wf-pins')).resolves.toEqual([
			{ nodeName: 'Get Job Alert Emails', itemCount: 2 },
			{ nodeName: 'Empty Pin', itemCount: 0 },
		]);
	});

	it('returns an empty pinned-data summary when the workflow has no pins', async () => {
		const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests();
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({ id: 'wf-clean' });

		await expect(adapter.getPinnedDataSummary?.('wf-clean')).resolves.toEqual([]);
	});

	it('preserves node-level execution options when returning WorkflowJSON', async () => {
		const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests();
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
			id: 'wf-settings',
			name: 'Debug Workflow',
			active: false,
			versionId: 'version-id',
			activeVersionId: null,
			isArchived: false,
			createdAt: new Date('2026-01-01'),
			updatedAt: new Date('2026-01-01'),
			nodes: [
				{
					id: 'debug-id',
					name: 'DebugHelper',
					type: 'n8n-nodes-base.debugHelper',
					typeVersion: 1,
					position: [208, 0],
					parameters: { category: 'randomData' },
					notes: 'Keep execution settings',
					notesInFlow: true,
					executeOnce: true,
					retryOnFail: true,
					maxTries: 5,
					waitBetweenTries: 2500,
					alwaysOutputData: true,
					onError: 'continueErrorOutput',
					extendsCredential: 'httpHeaderAuth',
					customTelemetryTags: { tag: [{ key: 'team', value: 'growth' }] },
				},
			],
			connections: {},
			settings: {},
		});

		const result = await adapter.getAsWorkflowJSON('wf-settings');

		expect(result.nodes[0]).toEqual(
			expect.objectContaining({
				notes: 'Keep execution settings',
				notesInFlow: true,
				executeOnce: true,
				retryOnFail: true,
				maxTries: 5,
				waitBetweenTries: 2500,
				alwaysOutputData: true,
				onError: 'continueErrorOutput',
				extendsCredential: 'httpHeaderAuth',
				customTelemetryTags: { tag: [{ key: 'team', value: 'growth' }] },
			}),
		);
	});

	// The agent reads a workflow with `get-as-code`, edits the file and saves it with
	// `build-workflow`, which writes the parsed nodes over the saved ones. A field this
	// read path drops is therefore not just missing from the code — it is erased from the
	// user's workflow on the next save.
	it('keeps every node-level setting through a get-as-code / build-workflow round trip', async () => {
		const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests({
			allowSendingParameterValues: true,
		});
		const savedNode = {
			id: 'http-id',
			name: 'Download Image',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [208, 0] as [number, number],
			parameters: { url: 'https://example.com/image', options: {} },
			credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Feishu Header' } },
			notes: 'Downloads the message image',
			notesInFlow: true,
			executeOnce: true,
			retryOnFail: true,
			maxTries: 4,
			waitBetweenTries: 1500,
			alwaysOutputData: true,
			onError: 'continueRegularOutput',
			extendsCredential: 'httpHeaderAuth',
			customTelemetryTags: { tag: [{ key: 'team', value: 'growth' }] },
		};
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
			id: 'wf-roundtrip',
			name: 'Round Trip',
			active: false,
			versionId: 'version-id',
			activeVersionId: null,
			isArchived: false,
			createdAt: new Date('2026-01-01'),
			updatedAt: new Date('2026-01-01'),
			nodes: [
				{
					id: 'trigger-id',
					name: 'Every Hour',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1.2,
					position: [0, 0],
					parameters: {},
				},
				savedNode,
			],
			connections: {
				'Every Hour': { main: [[{ node: 'Download Image', type: 'main', index: 0 }]] },
			},
			settings: {},
		});

		const json = await adapter.getAsWorkflowJSON('wf-roundtrip');
		// Same options `get-as-code` uses: ids in so node identity survives, positions out.
		const code = generateWorkflowCode({
			workflow: json,
			includeNodeIds: true,
			includePositions: false,
		});
		const rebuilt = parseWorkflowCode(code);

		const rebuiltNode = rebuilt.nodes.find((n) => n.name === 'Download Image');
		expect(rebuiltNode).toEqual(
			expect.objectContaining({
				credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Feishu Header' } },
				parameters: savedNode.parameters,
				notes: savedNode.notes,
				notesInFlow: true,
				executeOnce: true,
				retryOnFail: true,
				maxTries: 4,
				waitBetweenTries: 1500,
				alwaysOutputData: true,
				onError: 'continueRegularOutput',
				extendsCredential: 'httpHeaderAuth',
				customTelemetryTags: { tag: [{ key: 'team', value: 'growth' }] },
			}),
		);
	});

	it.each([
		{
			name: 'reads a legacy continueOnFail node as its onError equivalent',
			node: { continueOnFail: true },
			expected: 'continueRegularOutput',
		},
		{
			name: 'lets an explicit onError win over continueOnFail',
			node: { continueOnFail: true, onError: 'continueErrorOutput' },
			expected: 'continueErrorOutput',
		},
		{
			name: 'leaves onError unset when the node continues on neither',
			node: {},
			expected: undefined,
		},
	])('$name', async ({ node, expected }) => {
		const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests();
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
			id: 'wf-legacy',
			name: 'Legacy',
			active: false,
			versionId: 'version-id',
			activeVersionId: null,
			isArchived: false,
			createdAt: new Date('2026-01-01'),
			updatedAt: new Date('2026-01-01'),
			nodes: [
				{
					id: 'legacy-id',
					name: 'Legacy Node',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: [0, 0],
					parameters: {},
					...node,
				},
			],
			connections: {},
			settings: {},
		});

		const result = await adapter.getAsWorkflowJSON('wf-legacy');

		expect(result.nodes[0].onError).toBe(expected);
	});

	it('returns AI Gateway-managed credentials in a shape accepted by workflow codegen', async () => {
		const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests();
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
			id: 'wf-managed',
			name: 'Managed model workflow',
			active: false,
			versionId: 'version-id',
			activeVersionId: null,
			isArchived: false,
			createdAt: new Date('2026-01-01'),
			updatedAt: new Date('2026-01-01'),
			nodes: [
				{
					id: 'agent-id',
					name: 'AI Agent',
					type: '@n8n/n8n-nodes-langchain.agent',
					typeVersion: 3.1,
					position: [0, 0],
					parameters: { promptType: 'define', text: 'Summarize the input.' },
				},
				{
					id: 'model-id',
					name: 'Google Gemini Chat Model',
					type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
					typeVersion: 1.1,
					position: [0, 200],
					parameters: { modelName: 'models/gemini-3-flash-preview' },
					credentials: {
						googlePalmApi: {
							id: null,
							name: 'Gateway credits',
							__aiGatewayManaged: true,
						},
					},
				},
			],
			connections: {
				'Google Gemini Chat Model': {
					ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
				},
			},
			settings: {},
		});

		const workflow = await adapter.getAsWorkflowJSON('wf-managed');

		expect(workflow.nodes[1].credentials).toEqual({
			googlePalmApi: {
				id: null,
				name: 'Gateway credits',
				__aiGatewayManaged: true,
			},
		});
		const code = generateWorkflowCode(workflow);
		expect(code).toContain("newCredential('Gateway credits')");
		expect(code).not.toContain("newCredential('Gateway credits', 'null')");
	});

	it('returns the version graph with current workflow metadata when a versionId is passed', async () => {
		const { adapter, mockWorkflowHistoryService, mockUser } = createWorkflowAdapterForTests();
		mockWorkflowHistoryService.getVersion.mockResolvedValue({
			versionId: 'v-old',
			nodes: [
				{
					id: 'old-id',
					name: 'Old Node',
					type: 'n8n-nodes-base.set',
					typeVersion: 3,
					position: [0, 0],
					parameters: { keep: true },
				},
			],
			connections: { 'Old Node': {} },
			nodeGroups: null,
		});

		const result = await adapter.getAsWorkflowJSON('wf-new', 'v-old');

		expect(mockWorkflowHistoryService.getVersion).toHaveBeenCalledWith(mockUser, 'wf-new', 'v-old');
		expect(result.name).toBe('Test Workflow');
		expect(result.nodes[0]).toEqual(expect.objectContaining({ name: 'Old Node', typeVersion: 3 }));
		expect(result.connections).toEqual({ 'Old Node': {} });
	});

	it("returns the version's engine, not the draft's, when a versionId is passed", async () => {
		const { adapter, mockWorkflowHistoryService, mockWorkflowFinderService, savedWorkflow } =
			createWorkflowAdapterForTests();
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
			...savedWorkflow,
			settings: { engineType: 'v2', timezone: 'Europe/Berlin' },
		});
		mockWorkflowHistoryService.getVersion.mockResolvedValue({
			versionId: 'v-old',
			nodes: [],
			connections: {},
			nodeGroups: null,
			settings: { engineType: 'v1' },
		});
		const versionedSettings = mock<WorkflowVersionedSettingsService>();
		versionedSettings.forVersionRun.mockImplementation((settings, version) => ({
			...settings,
			...version.settings,
		}));
		const get = Container.get.bind(Container);
		const spy = vi
			.spyOn(Container, 'get')
			.mockImplementation(((token: Parameters<typeof Container.get>[0]) =>
				token === WorkflowVersionedSettingsService
					? versionedSettings
					: get(token)) as typeof Container.get);

		try {
			const result = await adapter.getAsWorkflowJSON('wf-new', 'v-old');

			expect(result.settings).toEqual({ engineType: 'v1', timezone: 'Europe/Berlin' });
		} finally {
			spy.mockRestore();
		}
	});

	describe('getLatestRunData', () => {
		const v1RunData = { Fetch: [makeTaskData([{ engine: 'v1' }])] };
		const v2RunData = { Fetch: [makeTaskData([{ engine: 'v2' }])] };

		let containerSpy: MockInstance | undefined;

		afterEach(() => {
			containerSpy?.mockRestore();
			containerSpy = undefined;
		});

		/**
		 * `v1StartedAt` and `v2StartedAt` set the newest run on each engine. Leave one
		 * out for a workflow without runs on that engine. `v2Error` fails the data plane.
		 */
		function setup(options: { v1StartedAt?: Date; v2StartedAt?: Date; v2Error?: Error }) {
			const executionRepository = {
				findOne: vi
					.fn()
					.mockResolvedValue(
						options.v1StartedAt ? { id: 'exec-v1', startedAt: options.v1StartedAt } : null,
					),
			};
			const harness = createWorkflowAdapterForTests({ executionRepository });

			const reader = mock<EngineV2ExecutionReader>();
			if (options.v2Error) {
				reader.findLatest.mockRejectedValue(options.v2Error);
			} else {
				reader.findLatest.mockResolvedValue(
					(options.v2StartedAt
						? makeExecution({ startedAt: options.v2StartedAt, runData: v2RunData })
						: undefined) as never,
				);
			}
			const persistence = mock<ExecutionPersistence>();
			persistence.findSingleExecution.mockResolvedValue(
				makeExecution({ runData: v1RunData }) as never,
			);
			const redaction = { processExecution: vi.fn() };

			containerSpy = vi.spyOn(Container, 'get').mockImplementation(((token: unknown) => {
				if (token === EngineV2ExecutionReader) return reader;
				if (token === ExecutionRedactionServiceProxy) return redaction;
				return persistence;
			}) as typeof Container.get);

			const getLatestRunData = harness.adapter.getLatestRunData as NonNullable<
				typeof harness.adapter.getLatestRunData
			>;
			return { ...harness, getLatestRunData, reader, persistence, redaction };
		}

		const older = new Date('2026-01-01T00:00:00Z');
		const newer = new Date('2026-01-02T00:00:00Z');

		it('returns the engine v2 run data when the engine v2 run is newer', async () => {
			const { getLatestRunData, reader, persistence, redaction } = setup({
				v1StartedAt: older,
				v2StartedAt: newer,
			});

			await expect(getLatestRunData('wf-new')).resolves.toEqual(v2RunData);
			expect(reader.findLatest).toHaveBeenCalledWith({}, ['wf-new']);
			expect(redaction.processExecution).toHaveBeenCalledTimes(1);
			expect(persistence.findSingleExecution).not.toHaveBeenCalled();
		});

		it('returns the v1 run data when the v1 run is newer', async () => {
			const { getLatestRunData, persistence } = setup({ v1StartedAt: newer, v2StartedAt: older });

			await expect(getLatestRunData('wf-new')).resolves.toEqual(v1RunData);
			expect(persistence.findSingleExecution).toHaveBeenCalledWith('exec-v1', expect.anything());
		});

		it('returns the engine v2 run data when the workflow has no v1 run', async () => {
			const { getLatestRunData } = setup({ v2StartedAt: older });

			await expect(getLatestRunData('wf-new')).resolves.toEqual(v2RunData);
		});

		it('returns the v1 run data when the workflow has no engine v2 run', async () => {
			const { getLatestRunData } = setup({ v1StartedAt: older });

			await expect(getLatestRunData('wf-new')).resolves.toEqual(v1RunData);
		});

		it('falls back to the v1 run data when the data plane fails', async () => {
			const { getLatestRunData, mockLogger } = setup({
				v1StartedAt: older,
				v2Error: new Error('data plane down'),
			});

			await expect(getLatestRunData('wf-new')).resolves.toEqual(v1RunData);
			expect(mockLogger.warn).toHaveBeenCalledWith(
				'Failed to read the latest engine v2 execution',
				{ workflowId: 'wf-new', error: 'data plane down' },
			);
		});

		it('returns null without a read when the user cannot read the executions', async () => {
			const { getLatestRunData, mockWorkflowFinderService, reader } = setup({
				v1StartedAt: older,
				v2StartedAt: newer,
			});
			mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue(null);

			await expect(getLatestRunData('wf-new')).resolves.toBeNull();
			expect(mockWorkflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
				'wf-new',
				expect.anything(),
				['workflow:read', 'execution:read'],
			);
			expect(reader.findLatest).not.toHaveBeenCalled();
		});
	});

	it('lists active workflows by default', async () => {
		const { adapter, mockWorkflowService, mockUser } = createWorkflowAdapterForTests();

		const result = await adapter.list({ limit: 10, query: 'Test' });

		expect(mockWorkflowService.getMany).toHaveBeenCalledWith(mockUser, {
			take: 10,
			filter: {
				isArchived: false,
				query: 'Test',
				projectId: 'team-project-id',
			},
		});
		expect(result.workflows).toEqual([
			expect.objectContaining({
				id: 'wf-new',
				isArchived: false,
			}),
		]);
	});

	it('reports how many workflows the name filter left out', async () => {
		const { adapter, mockWorkflowService, mockUser, savedWorkflow } =
			createWorkflowAdapterForTests();
		mockWorkflowService.getMany
			.mockResolvedValueOnce({ workflows: [savedWorkflow], count: 1 })
			.mockResolvedValueOnce({ workflows: [savedWorkflow], count: 3 });

		const result = await adapter.list({ query: 'PRD' });

		// Second call re-counts the same scope without the name filter.
		expect(mockWorkflowService.getMany).toHaveBeenNthCalledWith(2, mockUser, {
			take: 1,
			filter: { isArchived: false, projectId: 'team-project-id' },
		});
		expect(result.total).toBe(1);
		expect(result.totalInScope).toBe(3);
	});

	it('lists a caller-named project as a filter, leaving access resolution to getMany', async () => {
		const { adapter, mockWorkflowService, mockUser } = createWorkflowAdapterForTests();

		await adapter.list({ projectId: 'other-project-id' });

		// The user is still the one the query resolves readability from — the project
		// id only narrows it, so it can never widen what the caller may read.
		expect(mockWorkflowService.getMany).toHaveBeenCalledWith(mockUser, {
			take: 50,
			filter: { isArchived: false, projectId: 'other-project-id' },
		});
	});

	it('attributes the owning project only when the listing can span projects', async () => {
		const { adapter, mockWorkflowService, savedWorkflow } = createWorkflowAdapterForTests();
		mockWorkflowService.getMany.mockResolvedValue({
			workflows: [{ ...savedWorkflow, homeProject: { id: 'p2', name: 'Primary', type: 'team' } }],
			count: 1,
		});

		const instanceWide = await adapter.list({ scope: 'instance' });
		expect(instanceWide.workflows[0].project).toEqual({ id: 'p2', name: 'Primary' });

		// Narrowed to one project — repeating it on every row carries no information.
		const singleProject = await adapter.list({ projectId: 'p2' });
		expect(singleProject.workflows[0].project).toBeUndefined();
	});

	it('omits attribution when the listed row carries no home project', async () => {
		const { adapter, mockWorkflowService, savedWorkflow } = createWorkflowAdapterForTests();
		mockWorkflowService.getMany.mockResolvedValue({ workflows: [savedWorkflow], count: 1 });

		const result = await adapter.list({ scope: 'instance' });

		expect(result.workflows[0].project).toBeUndefined();
	});

	it('skips the extra count query when no name filter is given', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		const result = await adapter.list();

		expect(mockWorkflowService.getMany).toHaveBeenCalledTimes(1);
		expect(result.total).toBe(1);
		expect(result.totalInScope).toBe(1);
	});

	describe('folder attribution', () => {
		it('ignores folder options and adds no folder while folder exploration is off', async () => {
			const { adapter, mockWorkflowService, mockUser, mockFolderRepository, savedWorkflow } =
				createWorkflowAdapterForTests();
			mockWorkflowService.getMany.mockResolvedValue({
				workflows: [
					{ ...savedWorkflow, parentFolder: { id: 'f1', name: 'Triggers', parentFolderId: null } },
				],
				count: 1,
			});

			const result = await adapter.list({ folderPath: 'Triggers' });

			expect(mockWorkflowService.getMany).toHaveBeenCalledWith(mockUser, {
				take: 50,
				filter: { isArchived: false, projectId: 'team-project-id' },
			});
			expect(result.workflows[0]).not.toHaveProperty('folder');
			expect(result).not.toHaveProperty('folderResolution');
			expect(mockFolderRepository.getFolderPathsToRoot).not.toHaveBeenCalled();
		});

		it('attributes each row to its folder with a root-relative path when on', async () => {
			const { adapter, mockWorkflowService, mockFolderRepository, savedWorkflow } =
				createWorkflowAdapterForTests({ folderExploration: true, foldersLicensed: true });
			mockWorkflowService.getMany.mockResolvedValue({
				workflows: [
					{
						...savedWorkflow,
						id: 'wf-nested',
						homeProject: { id: 'team-project-id', name: 'Team' },
						parentFolder: { id: 'acme', name: 'Acme', parentFolderId: 'clients' },
					},
					{
						...savedWorkflow,
						id: 'wf-root',
						homeProject: { id: 'team-project-id', name: 'Team' },
						parentFolder: null,
					},
				],
				count: 2,
			});
			mockFolderRepository.getFolderPathsToRoot.mockResolvedValue(
				new Map([['acme', ['Clients', 'Acme']]]),
			);

			const result = await adapter.list();

			expect(mockFolderRepository.getFolderPathsToRoot).toHaveBeenCalledTimes(1);
			expect(mockFolderRepository.getFolderPathsToRoot).toHaveBeenCalledWith(['acme']);
			expect(result.workflows[0].folder).toEqual({
				id: 'acme',
				name: 'Acme',
				path: 'Clients/Acme',
			});
			expect(result.workflows[1].folder).toBeUndefined();
		});

		it('withholds folder attribution when the caller cannot list folders in the workflow project', async () => {
			const { adapter, mockWorkflowService, mockFolderRepository, savedWorkflow } =
				createWorkflowAdapterForTests({ folderExploration: true, foldersLicensed: true });
			mockedUserHasScopes.mockImplementation(
				async (_user, scopes) => !scopes.includes('folder:list'),
			);
			mockWorkflowService.getMany.mockResolvedValue({
				workflows: [
					{
						...savedWorkflow,
						id: 'wf-nested',
						parentFolder: { id: 'acme', name: 'Acme', parentFolderId: 'clients' },
					},
				],
				count: 1,
			});

			const result = await adapter.list();

			expect(result.workflows[0].folder).toBeUndefined();
			expect(mockFolderRepository.getFolderPathsToRoot).not.toHaveBeenCalled();
		});

		it('chunks the path lookup and merges the chunks on a large page', async () => {
			const { adapter, mockWorkflowService, mockFolderRepository, savedWorkflow } =
				createWorkflowAdapterForTests({ folderExploration: true, foldersLicensed: true });
			const rows = Array.from({ length: 1001 }, (_, index) => ({
				...savedWorkflow,
				id: `wf-${index}`,
				homeProject: { id: 'team-project-id', name: 'Team' },
				parentFolder: { id: `f-${index}`, name: `F${index}`, parentFolderId: null },
			}));
			mockWorkflowService.getMany.mockResolvedValue({ workflows: rows, count: rows.length });
			mockFolderRepository.getFolderPathsToRoot.mockImplementation(
				async (folderIds: string[]) => new Map(folderIds.map((id) => [id, ['Root', id]])),
			);

			const result = await adapter.list({ limit: 1001 });

			expect(mockFolderRepository.getFolderPathsToRoot).toHaveBeenCalledTimes(3);
			expect(
				mockFolderRepository.getFolderPathsToRoot.mock.calls.map(
					([folderIds]: [string[]]) => folderIds.length,
				),
			).toEqual([500, 500, 1]);
			// Every chunk lands in the merged map, so the last row still has its path.
			expect(result.workflows.at(-1)?.folder?.path).toBe('Root/f-1000');
		});

		it('skips the path lookup when no row on the page is in a folder', async () => {
			const { adapter, mockFolderRepository } = createWorkflowAdapterForTests({
				folderExploration: true,
			});

			await adapter.list();

			expect(mockFolderRepository.getFolderPathsToRoot).not.toHaveBeenCalled();
		});
	});

	describe('folder scoping', () => {
		const folders = [
			{
				id: 'clients',
				name: 'Clients',
				parentFolderId: null,
				homeProject: { id: 'team-project-id' },
			},
			{
				id: 'acme',
				name: 'Acme',
				parentFolderId: 'clients',
				homeProject: { id: 'team-project-id' },
			},
		];
		const paths = new Map([
			['clients', ['Clients']],
			['acme', ['Clients', 'Acme']],
		]);

		function withFolders(overrides?: {
			foldersLicensed?: boolean;
			omitFolderFinderService?: boolean;
		}) {
			const fixture = createWorkflowAdapterForTests({
				folderExploration: true,
				foldersLicensed: true,
				...overrides,
			});
			fixture.mockFolderRepository.getMany.mockResolvedValue(folders);
			fixture.mockFolderRepository.getFolderPathsToRoot.mockResolvedValue(paths);
			fixture.mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck.mockResolvedValue([
				'acme',
				'acme-child',
			]);
			return fixture;
		}

		describe('folder placement on create', () => {
			const minimalJson = { name: 'Placed workflow', nodes: [], connections: {} } as never;

			it('creates the workflow inside the resolved folder', async () => {
				const { adapter, mockWorkflowCreationService, mockUser } = withFolders();

				await adapter.createFromWorkflowJSON(minimalJson, { folderPath: 'Clients/Acme' });

				expect(mockWorkflowCreationService.createWorkflow).toHaveBeenCalledWith(
					mockUser,
					expect.anything(),
					expect.objectContaining({ parentFolderId: 'acme' }),
				);
			});

			it('refuses to create the workflow when the folder does not resolve', async () => {
				const { adapter, mockWorkflowCreationService, mockWorkflowService } = withFolders();

				await expect(
					adapter.createFromWorkflowJSON(minimalJson, { folderPath: 'Globex' }),
				).rejects.toMatchObject({
					folderResolution: {
						requested: 'Globex',
						reason: 'not-found',
						candidates: ['Clients', 'Clients/Acme'],
					},
				});
				// Nothing was written: an unplaced workflow at the root is the silent
				// degradation this option exists to remove.
				expect(mockWorkflowCreationService.createWorkflow).not.toHaveBeenCalled();
				expect(mockWorkflowService.update).not.toHaveBeenCalled();
			});

			it('refuses with an ambiguous resolution when two folders match', async () => {
				const { adapter, mockFolderRepository } = withFolders();
				// A second nested "Acme" — neither path is exactly "Acme", so the name
				// stage matches both and the request must not pick one.
				mockFolderRepository.getMany.mockResolvedValue([
					...folders,
					{
						id: 'acme-2',
						name: 'Acme',
						parentFolderId: 'partners',
						homeProject: { id: 'team-project-id' },
					},
				]);
				mockFolderRepository.getFolderPathsToRoot.mockResolvedValue(
					new Map([...paths, ['acme-2', ['Partners', 'Acme']]]),
				);

				await expect(
					adapter.createFromWorkflowJSON(minimalJson, { folderPath: 'Acme' }),
				).rejects.toMatchObject({ folderResolution: { reason: 'ambiguous' } });
			});

			it('reports folders as unsupported when the instance is not licensed for them', async () => {
				const { adapter } = withFolders({ foldersLicensed: false });

				await expect(
					adapter.createFromWorkflowJSON(minimalJson, { folderPath: 'Clients' }),
				).rejects.toMatchObject({ folderResolution: { reason: 'unsupported' } });
			});

			it('ignores a folder target while folder exploration is off', async () => {
				const { adapter, mockWorkflowService, mockUser } = createWorkflowAdapterForTests();

				await adapter.createFromWorkflowJSON(minimalJson, { folderPath: 'Clients/Acme' });

				expect(mockWorkflowService.update).toHaveBeenCalledWith(
					mockUser,
					expect.anything(),
					'wf-new',
					{ source: 'n8n-ai' },
				);
			});
		});

		it('finds a folder beyond the candidate scan cap by querying its exact name', async () => {
			const { adapter, mockFolderRepository, mockFolderFinderService, mockWorkflowService } =
				withFolders();
			// The capped scan would return other folders; only the exact-name query knows "Deep".
			mockFolderRepository.findManyByExactName.mockResolvedValue([{ id: 'deep', name: 'Deep' }]);
			mockFolderRepository.getFolderPathsToRoot.mockResolvedValue(
				new Map([...paths, ['deep', ['Archive', 'Deep']]]),
			);
			mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck.mockResolvedValue(['deep']);
			mockWorkflowService.getMany.mockResolvedValue({ workflows: [], count: 0 });

			const result = await adapter.list({ folderPath: 'Archive/Deep' });

			expect(result).not.toHaveProperty('folderResolution');
			expect(mockFolderRepository.findManyByExactName).toHaveBeenCalledWith(
				'team-project-id',
				'deep',
				200,
			);
			expect(mockFolderRepository.getMany).not.toHaveBeenCalled();
			expect(mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck).toHaveBeenCalledWith(
				'deep',
				true,
			);
		});

		it('resolves an explicit folderId with a targeted in-project lookup', async () => {
			const { adapter, mockFolderRepository, mockFolderFinderService, mockWorkflowService } =
				withFolders();
			mockFolderRepository.getMany.mockResolvedValue([]);
			mockFolderRepository.findOneOrFailFolderInProject.mockResolvedValue({
				id: 'deep',
				name: 'Deep',
				parentFolderId: 'archive',
			});
			mockFolderRepository.getFolderPathsToRoot.mockResolvedValue(
				new Map([['deep', ['Archive', 'Deep']]]),
			);
			mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck.mockResolvedValue(['deep']);
			mockWorkflowService.getMany.mockResolvedValue({ workflows: [], count: 0 });

			const result = await adapter.list({ folderId: 'deep' });

			expect(result).not.toHaveProperty('folderResolution');
			expect(mockFolderRepository.findOneOrFailFolderInProject).toHaveBeenCalledWith(
				'deep',
				'team-project-id',
				'workflow',
			);
		});

		it("checks folder:list against the workflow's home project, not the listing target, for a shared workflow", async () => {
			const { adapter, mockWorkflowService, savedWorkflow } = withFolders();
			mockWorkflowService.getMany.mockResolvedValue({
				workflows: [
					{
						...savedWorkflow,
						homeProject: { id: 'home-project-id', name: 'Home' },
						parentFolder: { id: 'f1', name: 'Secret', parentFolderId: null },
					},
				],
				count: 1,
			});
			// Granted on the project the caller listed, not on the workflow's actual
			// home project, where its parentFolder actually lives.
			mockedUserHasScopes.mockImplementation(
				async (_user, _scopes, _globalOnly, { projectId }) => projectId === 'p2',
			);

			const result = await adapter.list({ projectId: 'p2' });

			expect(result.workflows[0]).not.toHaveProperty('folder');
		});

		it('adds no folder attribution while the flag is on but folders are unlicensed', async () => {
			const { adapter, mockWorkflowService, mockFolderRepository, savedWorkflow } =
				createWorkflowAdapterForTests({ folderExploration: true, foldersLicensed: false });
			mockWorkflowService.getMany.mockResolvedValue({
				workflows: [
					{ ...savedWorkflow, parentFolder: { id: 'f1', name: 'Triggers', parentFolderId: null } },
				],
				count: 1,
			});

			const result = await adapter.list();

			expect(result.workflows[0]).not.toHaveProperty('folder');
			expect(mockFolderRepository.getFolderPathsToRoot).not.toHaveBeenCalled();
		});

		it('scopes the listing to the resolved folder and its subtree by default', async () => {
			const { adapter, mockWorkflowService, mockUser, mockFolderFinderService } = withFolders();
			mockWorkflowService.getMany
				.mockResolvedValueOnce({ workflows: [], count: 0 })
				.mockResolvedValueOnce({ workflows: [], count: 0 });

			await adapter.list({ folderPath: 'Clients/Acme', query: 'inbound' });

			expect(mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck).toHaveBeenCalledWith(
				'acme',
				true,
			);
			expect(mockWorkflowService.getMany).toHaveBeenNthCalledWith(1, mockUser, {
				take: 50,
				filter: {
					isArchived: false,
					projectId: 'team-project-id',
					parentFolderIds: ['acme', 'acme-child'],
					query: 'inbound',
				},
			});
			// The "in scope" re-count stays folder-scoped, so totalInScope describes the folder.
			expect(mockWorkflowService.getMany).toHaveBeenNthCalledWith(2, mockUser, {
				take: 1,
				filter: {
					isArchived: false,
					projectId: 'team-project-id',
					parentFolderIds: ['acme', 'acme-child'],
				},
			});
		});

		it('reads one level only with recursive: false', async () => {
			const { adapter, mockFolderFinderService } = withFolders();
			mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck.mockResolvedValue(['acme']);

			await adapter.list({ folderId: 'acme', recursive: false });

			expect(mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck).toHaveBeenCalledWith(
				'acme',
				false,
			);
		});

		it('returns no rows and a folderResolution when the folder does not resolve', async () => {
			const { adapter, mockWorkflowService } = withFolders();

			const result = await adapter.list({ folderPath: 'Globex' });

			expect(mockWorkflowService.getMany).not.toHaveBeenCalled();
			expect(result).toEqual({
				workflows: [],
				total: 0,
				totalInScope: 0,
				folderResolution: {
					requested: 'Globex',
					reason: 'not-found',
					candidates: ['Clients', 'Clients/Acme'],
				},
			});
		});

		it('reports folders as unsupported when the instance is not licensed for them', async () => {
			const { adapter, mockFolderRepository } = withFolders({ foldersLicensed: false });

			const result = await adapter.list({ folderPath: 'Clients' });

			expect(result.folderResolution).toEqual({
				requested: 'Clients',
				reason: 'unsupported',
				candidates: [],
			});
			expect(mockFolderRepository.getMany).not.toHaveBeenCalled();
		});

		it('scans only the named project for folders when projectId is given', async () => {
			const { adapter, mockFolderRepository } = withFolders();
			mockFolderRepository.findManyByExactName.mockResolvedValue([
				{ id: 'clients', name: 'Clients' },
			]);

			await adapter.list({ projectId: 'p2', folderPath: 'Clients' });

			// The exact-name lookup found it, so no candidate scan was needed.
			expect(mockFolderRepository.findManyByExactName).toHaveBeenCalledWith('p2', 'clients', 200);
			expect(mockFolderRepository.getMany).not.toHaveBeenCalled();
		});

		it('scans every accessible project for folders on an instance-wide listing', async () => {
			const { adapter, mockFolderRepository } = withFolders();

			await adapter.list({ scope: 'instance', folderPath: 'Clients' });

			expect(mockFolderRepository.getMany).toHaveBeenCalledTimes(2);
		});

		it('skips a project the user cannot list folders in, and never offers its folders', async () => {
			const { adapter, mockFolderRepository } = withFolders();
			mockedUserHasScopes.mockImplementation(
				async (_user, _scopes, _globalOnly, { projectId }) => projectId !== 'p2',
			);
			mockFolderRepository.getMany.mockImplementation(
				async ({ filter }: { filter: { projectId: string } }) =>
					filter.projectId === 'p2'
						? [{ id: 'secret', name: 'Secret', parentFolderId: null, homeProject: { id: 'p2' } }]
						: folders,
			);

			const result = await adapter.list({ scope: 'instance', folderPath: 'Nope' });

			expect(mockFolderRepository.getMany).toHaveBeenCalledTimes(1);
			expect(mockFolderRepository.getMany).toHaveBeenCalledWith({
				filter: { projectId: 'team-project-id' },
				select: { name: true },
				take: 200,
			});
			expect(result.folderResolution?.reason).toBe('not-found');
			expect(result.folderResolution?.candidates).not.toContain('Secret');
		});

		it('asks for a projectId instead of scanning when too many projects are in scope', async () => {
			const { adapter, mockFolderRepository, mockWorkflowService, mockProjectService } =
				withFolders();
			mockProjectService.getAccessibleProjects.mockResolvedValue(
				Array.from({ length: 21 }, (_, index) => ({ id: `p${index}` })),
			);

			const result = await adapter.list({ scope: 'instance', folderPath: 'Clients' });

			expect(mockFolderRepository.getMany).not.toHaveBeenCalled();
			expect(mockWorkflowService.getMany).not.toHaveBeenCalled();
			expect(result).toEqual({
				workflows: [],
				total: 0,
				totalInScope: 0,
				folderResolution: { requested: 'Clients', reason: 'scope-too-wide', candidates: [] },
			});
		});

		it('tracks a too-wide scope with no candidates', async () => {
			const { adapter, mockTelemetry, mockProjectService } = withFolders();
			mockProjectService.getAccessibleProjects.mockResolvedValue(
				Array.from({ length: 21 }, (_, index) => ({ id: `p${index}` })),
			);

			await adapter.list({ scope: 'instance', folderPath: 'Clients' });

			expect(mockTelemetry.track).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Builder listed workflows' }),
				expect.objectContaining({
					folder_scope: 'path',
					folder_resolution: 'scope_too_wide',
					candidate_count: 0,
					scope: 'instance',
					result_count: 0,
				}),
			);
		});

		it('reports folders as unsupported when the subtree finder is missing', async () => {
			const { adapter, mockWorkflowService } = withFolders({ omitFolderFinderService: true });

			const result = await adapter.list({ folderPath: 'Clients/Acme' });

			expect(result.folderResolution).toEqual({
				requested: 'Clients/Acme',
				reason: 'unsupported',
				candidates: [],
			});
			expect(mockWorkflowService.getMany).not.toHaveBeenCalled();
		});

		it('reports the folderId as requested when a path and an id are both given', async () => {
			const { adapter, mockTelemetry } = withFolders();

			const result = await adapter.list({ folderPath: 'Clients/Acme', folderId: 'ghost' });

			expect(result.folderResolution).toEqual({
				requested: 'ghost',
				reason: 'not-found',
				candidates: ['Clients', 'Clients/Acme'],
			});
			expect(mockTelemetry.track).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Builder listed workflows' }),
				expect.objectContaining({ folder_scope: 'id' }),
			);
		});

		it('reports a miss instead of widening when the folder expansion comes back empty', async () => {
			const { adapter, mockWorkflowService, mockFolderFinderService } = withFolders();
			// The finder returns no ids for a folder that no longer exists.
			mockFolderFinderService.findFolderFilterIdsWithoutAccessCheck.mockResolvedValue([]);

			const result = await adapter.list({ folderPath: 'Clients/Acme' });

			expect(mockWorkflowService.getMany).not.toHaveBeenCalled();
			expect(result.workflows).toEqual([]);
			expect(result.folderResolution).toEqual({
				requested: 'Clients/Acme',
				reason: 'not-found',
				candidates: ['Clients', 'Clients/Acme'],
			});
		});

		it('reports a miss for an empty folderPath rather than listing everything', async () => {
			const { adapter, mockWorkflowService } = withFolders();

			const result = await adapter.list({ folderPath: '' });

			expect(mockWorkflowService.getMany).not.toHaveBeenCalled();
			expect(result.folderResolution?.reason).toBe('not-found');
		});

		it('tracks every list call with the folder outcome, without folder names', async () => {
			const { adapter, mockTelemetry } = withFolders();

			await adapter.list({ folderPath: 'Clients/Acme' });

			expect(mockTelemetry.track).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Builder listed workflows' }),
				{
					user_id: 'user-1',
					thread_id: 'thread-1',
					folder_exploration_enabled: true,
					folder_scope: 'path',
					recursive: true,
					folder_resolution: 'resolved',
					scope: 'project',
					has_query: false,
					result_count: 1,
					total: 1,
				},
			);
			const [, props] = mockTelemetry.track.mock.calls.at(-1) as [unknown, Record<string, unknown>];
			expect(JSON.stringify(props)).not.toContain('Acme');
		});

		it('tracks list calls with the flag off too, so folder-scoped calls have a denominator', async () => {
			const { adapter, mockTelemetry } = createWorkflowAdapterForTests();

			await adapter.list({ query: 'x' });

			expect(mockTelemetry.track).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Builder listed workflows' }),
				expect.objectContaining({
					folder_exploration_enabled: false,
					folder_scope: 'none',
					has_query: true,
				}),
			);
		});

		it('tracks an unresolved folder with the candidate count', async () => {
			const { adapter, mockTelemetry } = withFolders();

			await adapter.list({ folderPath: 'Globex' });

			expect(mockTelemetry.track).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Builder listed workflows' }),
				expect.objectContaining({
					folder_scope: 'path',
					folder_resolution: 'not_found',
					candidate_count: 2,
					result_count: 0,
				}),
			);
		});

		it('does not fail the read when telemetry throws', async () => {
			const { adapter, mockTelemetry } = withFolders();
			mockTelemetry.track.mockImplementation(() => {
				throw new Error('rudderstack down');
			});

			await expect(adapter.list({ folderPath: 'Clients/Acme' })).resolves.toMatchObject({
				total: 1,
			});
		});
	});

	it('lists archived workflows when requested', async () => {
		const { adapter, mockWorkflowService, mockUser } = createWorkflowAdapterForTests();

		await adapter.list({ status: 'archived' });

		expect(mockWorkflowService.getMany).toHaveBeenCalledWith(mockUser, {
			take: 50,
			filter: {
				isArchived: true,
				projectId: 'team-project-id',
			},
		});
	});

	it('omits the archived filter when listing all workflows', async () => {
		const { adapter, mockWorkflowService, mockUser } = createWorkflowAdapterForTests();

		await adapter.list({ status: 'all' });

		expect(mockWorkflowService.getMany).toHaveBeenCalledWith(mockUser, {
			take: 50,
			filter: { projectId: 'team-project-id' },
		});
	});

	// The shell carries no nodes; the `update()` adds the generated content.
	it('creates the shell through the creation service in the bound project', async () => {
		const { adapter, mockProjectRepository, mockWorkflowCreationService, mockUser } =
			createWorkflowAdapterForTests();

		await adapter.createFromWorkflowJSON(minimalWorkflowJSON);

		expect(mockProjectRepository.getPersonalProjectForUserOrFail).not.toHaveBeenCalled();
		expect(mockWorkflowCreationService.createWorkflow).toHaveBeenCalledWith(
			mockUser,
			expect.objectContaining({ name: minimalWorkflowJSON.name, nodes: [] }),
			{ projectId: 'team-project-id', source: 'n8n-ai', skipHistoryVersion: true },
		);
	});

	it('does not update or archive when the creation service rejects the shell', async () => {
		const { adapter, mockWorkflowCreationService, mockWorkflowService } =
			createWorkflowAdapterForTests();
		mockWorkflowCreationService.createWorkflow.mockRejectedValue(new Error('blocked'));

		await expect(adapter.createFromWorkflowJSON(minimalWorkflowJSON)).rejects.toThrow('blocked');

		expect(mockWorkflowService.update).not.toHaveBeenCalled();
		expect(mockWorkflowService.archive).not.toHaveBeenCalled();
	});

	it('throws when the run has no bound project', async () => {
		const { adapter } = createWorkflowAdapterForTests({ projectId: null });

		await expect(adapter.createFromWorkflowJSON(minimalWorkflowJSON)).rejects.toThrow(
			'this Instance AI run has no bound project',
		);
	});

	it('rejects when the user lacks workflow:create scope in the bound project', async () => {
		mockedUserHasScopes.mockResolvedValue(false);
		const { adapter } = createWorkflowAdapterForTests();

		await expect(adapter.createFromWorkflowJSON(minimalWorkflowJSON)).rejects.toThrow(
			'User does not have the required permissions in this project',
		);
	});

	it('tracks workflow id when publishing a builder workflow', async () => {
		const { adapter, mockTelemetry } = createWorkflowAdapterForTests();

		await adapter.publish('wf-new');

		expect(mockTelemetry.track).toHaveBeenCalledWith('Builder published workflow', {
			user_id: 'user-1',
			thread_id: 'thread-1',
			workflow_id: 'wf-new',
			executed_by: 'ai',
		});
	});

	it.each(['control', 'variant', undefined] as const)(
		'carries setup assignment %s on workflow creation, updates, and publishing',
		async (setupPanelVariant) => {
			const { adapter, mockTelemetry } = createWorkflowAdapterForTests({ setupPanelVariant });
			await adapter.createFromWorkflowJSON(minimalWorkflowJSON);
			await adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON);
			await adapter.publish('wf-new');

			for (const event of [
				'Builder created workflow',
				'Builder modified workflow',
				'Builder published workflow',
			]) {
				const properties = mockTelemetry.track.mock.calls.find(([name]) => name === event)?.[1];
				expect(properties).toMatchObject({
					user_id: 'user-1',
					thread_id: 'thread-1',
					workflow_id: 'wf-new',
				});
				if (setupPanelVariant) {
					expect(properties).toMatchObject({
						variant: setupPanelVariant,
						[`$feature/${INSTANCE_AI_SETUP_PANEL_FLAG}`]: setupPanelVariant,
					});
				} else {
					expect(properties).not.toHaveProperty('variant');
					expect(properties).not.toHaveProperty(`$feature/${INSTANCE_AI_SETUP_PANEL_FLAG}`);
				}
			}
		},
	);

	it('marks the workflow as AI-builder temporary when markAsAiTemporary is true', async () => {
		const { adapter, mockWorkflowRepository, mockAiBuilderTemporaryWorkflowRepository } =
			createWorkflowAdapterForTests();

		await adapter.createFromWorkflowJSON(minimalWorkflowJSON, {
			markAsAiTemporary: true,
		});

		expect(mockWorkflowRepository.create).toHaveBeenCalledWith(
			expect.not.objectContaining({ meta: expect.anything() }),
		);
		expect(mockAiBuilderTemporaryWorkflowRepository.mark).toHaveBeenCalledWith(
			'wf-new',
			'thread-1',
		);
	});

	it('archives the shell when the temporary marker cannot be written', async () => {
		const { adapter, mockAiBuilderTemporaryWorkflowRepository, mockWorkflowService, mockUser } =
			createWorkflowAdapterForTests();
		const markError = new Error('marker write failed');
		mockAiBuilderTemporaryWorkflowRepository.mark.mockRejectedValueOnce(markError);

		await expect(
			adapter.createFromWorkflowJSON(minimalWorkflowJSON, { markAsAiTemporary: true }),
		).rejects.toBe(markError);

		expect(mockWorkflowService.update).not.toHaveBeenCalled();
		expect(mockWorkflowService.archive).toHaveBeenCalledWith(mockUser, 'wf-new', {
			skipArchived: true,
			source: 'n8n-ai',
		});
	});

	it('does not create a temporary workflow that has no thread to mark it', async () => {
		const { adapter, mockWorkflowCreationService } = createWorkflowAdapterForTests({
			threadId: null,
		});

		await expect(
			adapter.createFromWorkflowJSON(minimalWorkflowJSON, { markAsAiTemporary: true }),
		).rejects.toThrow('Cannot mark AI-builder temporary workflow without a thread ID');

		expect(mockWorkflowCreationService.createWorkflow).not.toHaveBeenCalled();
	});

	it('archives and unmarks the temporary shell when create update fails', async () => {
		const { adapter, mockAiBuilderTemporaryWorkflowRepository, mockWorkflowService, mockUser } =
			createWorkflowAdapterForTests();
		const saveError = new Error('save failed');
		mockWorkflowService.update.mockRejectedValueOnce(saveError);

		await expect(
			adapter.createFromWorkflowJSON(minimalWorkflowJSON, {
				markAsAiTemporary: true,
			}),
		).rejects.toBe(saveError);

		expect(mockWorkflowService.archive).toHaveBeenCalledWith(mockUser, 'wf-new', {
			skipArchived: true,
			source: 'n8n-ai',
		});
		expect(mockAiBuilderTemporaryWorkflowRepository.unmark).toHaveBeenCalledWith('wf-new');
	});

	it('archives and unmarks the temporary shell when credential tamper protection fails', async () => {
		const {
			adapter,
			mockAiBuilderTemporaryWorkflowRepository,
			mockEnterpriseWorkflowService,
			mockWorkflowService,
			mockUser,
		} = createWorkflowAdapterForTests({ sharingEnabled: true });
		const saveError = new Error('credential access denied');
		mockEnterpriseWorkflowService.preventTampering.mockRejectedValueOnce(saveError);

		await expect(
			adapter.createFromWorkflowJSON(minimalWorkflowJSON, {
				markAsAiTemporary: true,
			}),
		).rejects.toBe(saveError);

		expect(mockWorkflowService.update).not.toHaveBeenCalled();
		expect(mockWorkflowService.archive).toHaveBeenCalledWith(mockUser, 'wf-new', {
			skipArchived: true,
			source: 'n8n-ai',
		});
		expect(mockAiBuilderTemporaryWorkflowRepository.unmark).toHaveBeenCalledWith('wf-new');
	});

	it('preserves the original create error when shell cleanup fails', async () => {
		const { adapter, mockAiBuilderTemporaryWorkflowRepository, mockLogger, mockWorkflowService } =
			createWorkflowAdapterForTests();
		const saveError = new Error('save failed');
		const cleanupError = new Error('cleanup failed');
		mockWorkflowService.update.mockRejectedValueOnce(saveError);
		mockWorkflowService.archive.mockRejectedValueOnce(cleanupError);

		await expect(
			adapter.createFromWorkflowJSON(minimalWorkflowJSON, {
				markAsAiTemporary: true,
			}),
		).rejects.toBe(saveError);

		expect(mockAiBuilderTemporaryWorkflowRepository.unmark).not.toHaveBeenCalled();
		expect(mockLogger.warn).toHaveBeenCalledWith(
			'Failed to clean up AI-builder workflow shell after create failure',
			{
				threadId: 'thread-1',
				workflowId: 'wf-new',
				error: 'cleanup failed',
			},
		);
	});

	it('does not mark the workflow as AI-builder temporary when markAsAiTemporary is omitted', async () => {
		const { adapter, mockWorkflowRepository } = createWorkflowAdapterForTests();

		await adapter.createFromWorkflowJSON(minimalWorkflowJSON);

		expect(mockWorkflowRepository.create).toHaveBeenCalledWith(
			expect.not.objectContaining({ meta: expect.anything() }),
		);
	});

	it('persists pinData as an empty object (not undefined) when the SDK workflow has no pinData', async () => {
		// Regression: explicit `pinData: undefined` round-tripped as SQL NULL,
		// which then crashed `getDataLastExecutedNodeData` on test-webhook runs.
		// Match the manual UI path, which stores `{}`.
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		await adapter.createFromWorkflowJSON(minimalWorkflowJSON);

		expect(mockWorkflowService.update).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ pinData: {} }),
			expect.anything(),
			expect.anything(),
		);
	});

	it('defaults executionOrder to v1 when the SDK workflow declares no settings', async () => {
		// Regression: the SDK omits the settings argument when empty, so AI-authored
		// workflows persisted with `{}` and ran on legacy v0.
		Container.get(EngineConfig).defaultType = 'v1';
		const { adapter, mockWorkflowRepository, mockWorkflowService } =
			createWorkflowAdapterForTests();

		await adapter.createFromWorkflowJSON(minimalWorkflowJSON);

		expect(mockWorkflowRepository.create).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ settings: { executionOrder: 'v1' } }),
		);
		expect(mockWorkflowService.update).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ settings: { executionOrder: 'v1' } }),
			expect.anything(),
			expect.anything(),
		);
	});

	it('keeps an explicit executionOrder from the SDK workflow', async () => {
		Container.get(EngineConfig).defaultType = 'v1';
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		await adapter.createFromWorkflowJSON({
			...minimalWorkflowJSON,
			settings: { executionOrder: 'v0' },
		} as unknown as WorkflowJSON);

		expect(mockWorkflowService.update).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ settings: { executionOrder: 'v0' } }),
			expect.anything(),
			expect.anything(),
		);
	});

	describe('default engine', () => {
		const withEngine = (engineType: 'v1' | 'v2') =>
			({ ...minimalWorkflowJSON, settings: { engineType } }) as unknown as WorkflowJSON;

		const activateEngineV2Module = () =>
			vi
				.spyOn(Container.get(ModuleRegistry), 'isActive')
				.mockImplementation((name) => name === 'engine-v2');

		afterEach(() => {
			Container.get(EngineConfig).defaultType = 'v1';
			vi.restoreAllMocks();
		});

		it('saves a workflow without an engine on v2 when the default is v2 and the module is active', async () => {
			Container.get(EngineConfig).defaultType = 'v2';
			activateEngineV2Module();
			const { adapter, mockWorkflowRepository } = createWorkflowAdapterForTests();

			await adapter.createFromWorkflowJSON(minimalWorkflowJSON);

			expect(mockWorkflowRepository.create).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({ settings: { executionOrder: 'v1', engineType: 'v2' } }),
			);
		});

		it.each([
			{ engineType: 'v1' as const, defaultType: 'v2' as const },
			{ engineType: 'v2' as const, defaultType: 'v1' as const },
		])(
			'keeps an explicit $engineType when the default is $defaultType',
			async ({ engineType, defaultType }) => {
				Container.get(EngineConfig).defaultType = defaultType;
				activateEngineV2Module();
				const { adapter, mockWorkflowRepository } = createWorkflowAdapterForTests();

				await adapter.createFromWorkflowJSON(withEngine(engineType));

				expect(mockWorkflowRepository.create).toHaveBeenNthCalledWith(
					1,
					expect.objectContaining({ settings: { executionOrder: 'v1', engineType } }),
				);
			},
		);

		it('writes no engine when the default is v2 but the module is not active', async () => {
			Container.get(EngineConfig).defaultType = 'v2';
			const { adapter, mockWorkflowRepository } = createWorkflowAdapterForTests();

			await adapter.createFromWorkflowJSON(minimalWorkflowJSON);

			expect(mockWorkflowRepository.create).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({ settings: { executionOrder: 'v1' } }),
			);
		});
	});

	describe('execution timeout', () => {
		const withTimeout = (executionTimeout: number) =>
			({ ...minimalWorkflowJSON, settings: { executionTimeout } }) as unknown as WorkflowJSON;

		it('rejects a create when executionTimeout is above the configured maximum', async () => {
			const { adapter, mockWorkflowCreationService, mockWorkflowService } =
				createWorkflowAdapterForTests({ maxExecutionTimeout: 2400 });

			await expect(adapter.createFromWorkflowJSON(withTimeout(3000))).rejects.toThrow(
				"executionTimeout (3000s) exceeds this instance's maximum of 2400s. Set executionTimeout to 2400 or less.",
			);
			expect(mockWorkflowCreationService.createWorkflow).not.toHaveBeenCalled();
			expect(mockWorkflowService.update).not.toHaveBeenCalled();
		});

		it.each([2400, 300, -1])('accepts a create with executionTimeout %s', async (timeout) => {
			const { adapter, mockWorkflowService } = createWorkflowAdapterForTests({
				maxExecutionTimeout: 2400,
			});

			await adapter.createFromWorkflowJSON(withTimeout(timeout));

			expect(mockWorkflowService.update).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					settings: expect.objectContaining({ executionTimeout: timeout }),
				}),
				expect.anything(),
				expect.anything(),
			);
		});

		it('accepts any executionTimeout when no maximum is configured', async () => {
			const { adapter, mockWorkflowService } = createWorkflowAdapterForTests({
				maxExecutionTimeout: -1,
			});

			await adapter.createFromWorkflowJSON(withTimeout(99999));

			expect(mockWorkflowService.update).toHaveBeenCalled();
		});

		it('rejects an update that sets executionTimeout above the configured maximum', async () => {
			const { adapter, mockWorkflowService } = createWorkflowAdapterForTests({
				maxExecutionTimeout: 2400,
			});

			await expect(
				adapter.updateFromWorkflowJSON('wf-existing', withTimeout(3000)),
			).rejects.toThrow("exceeds this instance's maximum of 2400s");
			expect(mockWorkflowService.update).not.toHaveBeenCalled();
		});

		it('accepts an update that keeps a stored executionTimeout above the maximum', async () => {
			// The maximum can be lowered after a workflow was saved. An unchanged
			// value must not make the workflow impossible to save.
			const { adapter, mockWorkflowRepository, mockWorkflowService, savedWorkflow } =
				createWorkflowAdapterForTests({ maxExecutionTimeout: 2400 });
			mockWorkflowRepository.findOne.mockResolvedValue({
				...savedWorkflow,
				settings: { executionTimeout: 3000 },
			});

			await adapter.updateFromWorkflowJSON('wf-existing', withTimeout(3000));

			expect(mockWorkflowService.update).toHaveBeenCalled();
		});

		it('reads the stored workflow once when both executionTimeout and redactionPolicy need it', async () => {
			const { adapter, mockWorkflowRepository, mockSharedWorkflowRepository, savedWorkflow } =
				createWorkflowAdapterForTests({ maxExecutionTimeout: 2400 });
			mockWorkflowRepository.findOne.mockResolvedValue({
				...savedWorkflow,
				settings: { executionTimeout: 3000, redactionPolicy: 'none' },
			});
			Object.assign(mockSharedWorkflowRepository, {
				getWorkflowOwningProject: vi.fn().mockResolvedValue({ id: 'team-project-id' }),
			});

			await adapter.updateFromWorkflowJSON('wf-existing', {
				...minimalWorkflowJSON,
				settings: { executionTimeout: 3000, redactionPolicy: 'none' },
			} as unknown as WorkflowJSON);

			expect(mockWorkflowRepository.findOne).toHaveBeenCalledTimes(1);
		});

		it('accepts an update with executionTimeout within the maximum without reading the stored workflow', async () => {
			const { adapter, mockWorkflowRepository, mockWorkflowService } =
				createWorkflowAdapterForTests({ maxExecutionTimeout: 2400 });

			await adapter.updateFromWorkflowJSON('wf-existing', withTimeout(1200));

			expect(mockWorkflowRepository.findOne).not.toHaveBeenCalled();
			expect(mockWorkflowService.update).toHaveBeenCalled();
		});
	});

	it('does not inject executionOrder on update, leaving the stored value to the merge', async () => {
		// update merges over stored settings, so forcing v1 here would upgrade a
		// workflow the user deliberately kept on v0.
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		await adapter.updateFromWorkflowJSON('wf-existing', minimalWorkflowJSON);

		expect(mockWorkflowService.update).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ settings: {} }),
			expect.anything(),
			expect.anything(),
		);
	});

	it('notifies open editors after a successful update so stale canvases reload', async () => {
		// Without this an open editor keeps state the save replaced (e.g. cleared
		// pinned data) and resurrects it via the overwrite-conflict dialog.
		const { adapter, mockCollaborationService, mockUser } = createWorkflowAdapterForTests();

		await adapter.updateFromWorkflowJSON('wf-existing', minimalWorkflowJSON);

		expect(mockCollaborationService.broadcastWorkflowUpdate).toHaveBeenCalledWith(
			'wf-existing',
			mockUser.id,
		);
	});

	it('does not notify editors when the update fails', async () => {
		const { adapter, mockCollaborationService, mockWorkflowService } =
			createWorkflowAdapterForTests();
		mockWorkflowService.update.mockRejectedValueOnce(new Error('save failed'));

		await expect(
			adapter.updateFromWorkflowJSON('wf-existing', minimalWorkflowJSON),
		).rejects.toThrow('save failed');
		expect(mockCollaborationService.broadcastWorkflowUpdate).not.toHaveBeenCalled();
	});

	it('clears existing node groups when the SDK workflow declares none (update is authoritative)', async () => {
		// Regression: the SDK omits `nodeGroups` when no `.group(...)` is declared. The
		// update path must treat that as "no groups" and send [] so a removed group is
		// dropped — not silently preserved and then rejected by group validation.
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		await adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON);

		expect(mockWorkflowService.update).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ nodeGroups: [] }),
			expect.anything(),
			expect.anything(),
		);
	});

	it('writes the node groups the SDK workflow declares', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		const nodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: ['node-1'] }];
		const workflow = {
			name: 'Test',
			nodes: [
				{
					id: 'node-1',
					name: 'Set',
					type: 'n8n-nodes-base.set',
					typeVersion: 3,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
			nodeGroups,
		} as unknown as WorkflowJSON;

		await adapter.updateFromWorkflowJSON('wf-new', workflow);

		const updateData = mockWorkflowService.update.mock.calls[0]?.[1] as { nodeGroups: unknown };
		expect(updateData.nodeGroups).toEqual(nodeGroups);
	});

	it('strips id-less credential references before creating a workflow', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		const workflow = {
			name: 'Test',
			nodes: [
				{
					id: 'node-1',
					name: 'Slack',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.5,
					position: [0, 0],
					parameters: {},
					credentials: {
						slackApi: { name: 'Slack' },
						gmailOAuth2: { id: '', name: 'Gmail' },
						openAiApi: { id: null, name: 'OpenAI' },
						httpHeaderAuth: { id: 'cred-1', name: 'HTTP Header' },
					},
				},
			],
			connections: {},
		} as unknown as WorkflowJSON;

		await adapter.createFromWorkflowJSON(workflow);

		const updateData = mockWorkflowService.update.mock.calls[0]?.[1] as { nodes: INode[] };
		expect(updateData.nodes[0].credentials).toEqual({
			httpHeaderAuth: { id: 'cred-1', name: 'HTTP Header' },
		});
	});

	it('keeps AI Gateway-managed credential references before creating a workflow', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		const workflow = {
			name: 'Test',
			nodes: [
				{
					id: 'node-1',
					name: 'Gemini',
					type: 'n8n-nodes-base.lmChatGoogleGemini',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
					credentials: {
						googlePalmApi: { id: null, name: '', __aiGatewayManaged: true },
						openAiApi: { id: null, name: 'OpenAI' },
					},
				},
			],
			connections: {},
		} as unknown as WorkflowJSON;

		await adapter.createFromWorkflowJSON(workflow);

		const updateData = mockWorkflowService.update.mock.calls[0]?.[1] as { nodes: INode[] };
		expect(updateData.nodes[0].credentials).toEqual({
			googlePalmApi: { id: null, name: '', __aiGatewayManaged: true },
		});
		expect(AI_GATEWAY_MANAGED_TAG).toBe('__AI_GATEWAY_MANAGED__');
	});

	it('normalizes the managed tag written as a credential id into the runtime sentinel on save', async () => {
		// The builder may write `newCredential('n8n credits', '__AI_GATEWAY_MANAGED__')`,
		// which reaches update as `{ id: '__AI_GATEWAY_MANAGED__', name }`. It must be
		// converted to the null-id sentinel so the runtime never treats the tag as a
		// real, DB-resolvable credential id.
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		const workflow = {
			name: 'Test',
			nodes: [
				{
					id: 'node-1',
					name: 'Gemini',
					type: 'n8n-nodes-base.lmChatGoogleGemini',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
					credentials: {
						googlePalmApi: { id: AI_GATEWAY_MANAGED_TAG, name: 'n8n credits' },
					},
				},
			],
			connections: {},
		} as unknown as WorkflowJSON;

		await adapter.updateFromWorkflowJSON('wf-existing', workflow);

		const updateData = mockWorkflowService.update.mock.calls[0]?.[1] as { nodes: INode[] };
		expect(updateData.nodes[0].credentials).toEqual({
			googlePalmApi: { id: null, name: 'n8n credits', __aiGatewayManaged: true },
		});
	});

	it('removes the credentials object when every reference lacks an id during update', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		const workflow = {
			name: 'Test',
			nodes: [
				{
					id: 'node-1',
					name: 'Slack',
					type: 'n8n-nodes-base.slack',
					typeVersion: 2.5,
					position: [0, 0],
					parameters: {},
					credentials: {
						slackApi: { name: 'Slack' },
						gmailOAuth2: { id: '  ', name: 'Gmail' },
					},
				},
			],
			connections: {},
		} as unknown as WorkflowJSON;

		await adapter.updateFromWorkflowJSON('wf-new', workflow);

		const updateData = mockWorkflowService.update.mock.calls[0]?.[1] as { nodes: INode[] };
		expect(updateData.nodes[0].credentials).toBeUndefined();
	});

	it('forwards expectedChecksum to workflowService.update', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		await adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON, {
			expectedChecksum: 'expected-checksum',
		});

		expect(mockWorkflowService.update).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			'wf-new',
			expect.objectContaining({ expectedChecksum: 'expected-checksum', source: 'n8n-ai' }),
		);
	});

	it('throws WorkflowSaveConflictError when expectedChecksum mismatches', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		mockWorkflowService.update.mockRejectedValueOnce(new ConflictError('conflict'));

		await expect(
			adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON, {
				expectedChecksum: 'stale-checksum',
			}),
		).rejects.toBeInstanceOf(WorkflowSaveConflictError);
	});

	it('throws WorkflowNotFoundError when workflowService.update cannot find the workflow', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		mockWorkflowService.update.mockRejectedValueOnce(
			new NotFoundError(
				'You do not have permission to update this workflow. Ask the owner to share it with you.',
			),
		);

		await expect(
			adapter.updateFromWorkflowJSON('wf-missing', minimalWorkflowJSON),
		).rejects.toBeInstanceOf(WorkflowNotFoundError);
	});

	it('returns a checksum on create and update saves', async () => {
		const { adapter } = createWorkflowAdapterForTests();

		const created = await adapter.createFromWorkflowJSON(minimalWorkflowJSON);
		const updated = await adapter.updateFromWorkflowJSON('wf-new', minimalWorkflowJSON);

		expect(created.checksum).toEqual(expect.any(String));
		expect(updated.checksum).toEqual(expect.any(String));
	});

	it('clears the AI-builder temporary marker when promoting the main workflow', async () => {
		const { adapter, mockAiBuilderTemporaryWorkflowRepository, mockWorkflowRepository } =
			createWorkflowAdapterForTests();
		mockAiBuilderTemporaryWorkflowRepository.existsForWorkflow.mockResolvedValue(true);

		await adapter.clearAiTemporary('wf-new');

		expect(mockAiBuilderTemporaryWorkflowRepository.unmark).toHaveBeenCalledWith('wf-new');
		expect(mockWorkflowRepository.update).not.toHaveBeenCalled();
	});

	it('archives and unmarks an unpromoted AI-builder temporary workflow', async () => {
		const { adapter, mockAiBuilderTemporaryWorkflowRepository, mockWorkflowService } =
			createWorkflowAdapterForTests();
		mockAiBuilderTemporaryWorkflowRepository.existsForWorkflow.mockResolvedValue(true);

		await expect(adapter.archiveIfAiTemporary('wf-new')).resolves.toBe(true);

		expect(mockWorkflowService.archive).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'user-1' }),
			'wf-new',
			{ skipArchived: true, source: 'n8n-ai' },
		);
		expect(mockAiBuilderTemporaryWorkflowRepository.unmark).toHaveBeenCalledWith('wf-new');
	});

	it('unmarks already-archived temporary workflows without archiving again', async () => {
		const {
			adapter,
			mockAiBuilderTemporaryWorkflowRepository,
			mockWorkflowFinderService,
			mockWorkflowService,
		} = createWorkflowAdapterForTests();
		mockAiBuilderTemporaryWorkflowRepository.existsForWorkflow.mockResolvedValue(true);
		mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
			id: 'wf-archived',
			isArchived: true,
		});

		await expect(adapter.archiveIfAiTemporary('wf-archived')).resolves.toBe(false);

		expect(mockWorkflowService.archive).not.toHaveBeenCalled();
		expect(mockAiBuilderTemporaryWorkflowRepository.unmark).toHaveBeenCalledWith('wf-archived');
	});

	describe('with a temporary workflow marker store', () => {
		function createMarkers(marked: string[] = []) {
			const ids = new Set(marked);
			return {
				mark: vi.fn(async (id: string) => {
					ids.add(id);
				}),
				unmark: vi.fn(async (id: string) => {
					ids.delete(id);
				}),
				has: vi.fn(async (id: string) => ids.has(id)),
				list: vi.fn(async () => [...ids]),
			} satisfies TemporaryWorkflowMarkers;
		}

		it('marks a new temporary workflow in the store, not in the table', async () => {
			const markers = createMarkers();
			const { adapter, mockAiBuilderTemporaryWorkflowRepository } = createWorkflowAdapterForTests({
				temporaryWorkflowMarkers: markers,
			});

			await adapter.createFromWorkflowJSON(minimalWorkflowJSON, { markAsAiTemporary: true });

			expect(markers.mark).toHaveBeenCalledWith('wf-new');
			expect(mockAiBuilderTemporaryWorkflowRepository.mark).not.toHaveBeenCalled();
		});

		it('archives the shell when the store cannot mark it', async () => {
			const markers = createMarkers();
			const markError = new Error('thread write failed');
			markers.mark.mockRejectedValueOnce(markError);
			const { adapter, mockWorkflowService, mockUser } = createWorkflowAdapterForTests({
				temporaryWorkflowMarkers: markers,
			});

			await expect(
				adapter.createFromWorkflowJSON(minimalWorkflowJSON, { markAsAiTemporary: true }),
			).rejects.toBe(markError);

			expect(mockWorkflowService.update).not.toHaveBeenCalled();
			expect(mockWorkflowService.archive).toHaveBeenCalledWith(mockUser, 'wf-new', {
				skipArchived: true,
				source: 'n8n-ai',
			});
		});

		it('clears the marker in the store when promoting the main workflow', async () => {
			const markers = createMarkers(['wf-new']);
			const { adapter, mockAiBuilderTemporaryWorkflowRepository } = createWorkflowAdapterForTests({
				temporaryWorkflowMarkers: markers,
			});

			await adapter.clearAiTemporary('wf-new');

			expect(markers.unmark).toHaveBeenCalledWith('wf-new');
			expect(mockAiBuilderTemporaryWorkflowRepository.existsForWorkflow).not.toHaveBeenCalled();
		});

		it('archives a workflow that the store still marks, and leaves an unmarked one', async () => {
			const markers = createMarkers(['wf-new']);
			const { adapter, mockWorkflowService } = createWorkflowAdapterForTests({
				temporaryWorkflowMarkers: markers,
			});

			await expect(adapter.archiveIfAiTemporary('wf-new')).resolves.toBe(true);
			expect(markers.unmark).toHaveBeenCalledWith('wf-new');
			expect(mockWorkflowService.archive).toHaveBeenCalledTimes(1);

			await expect(adapter.archiveIfAiTemporary('wf-new')).resolves.toBe(false);
			expect(mockWorkflowService.archive).toHaveBeenCalledTimes(1);
		});
	});

	it('archives a workflow as the Assistant', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		await adapter.archive('wf-1');

		expect(mockWorkflowService.archive).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'user-1' }),
			'wf-1',
			{ skipArchived: true, source: 'n8n-ai' },
		);
	});

	it('unarchives a workflow as the Assistant', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();

		await adapter.unarchive('wf-1');

		expect(mockWorkflowService.unarchive).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'user-1' }),
			'wf-1',
			{ source: 'n8n-ai' },
		);
	});

	it('throws when archive cannot find or access the workflow', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		mockWorkflowService.archive.mockResolvedValueOnce(undefined);

		await expect(adapter.archive('wf-missing')).rejects.toThrow(
			'Workflow wf-missing not found or not accessible',
		);
	});

	it('throws when unarchive cannot find or access the workflow', async () => {
		const { adapter, mockWorkflowService } = createWorkflowAdapterForTests();
		mockWorkflowService.unarchive.mockResolvedValueOnce(undefined);

		await expect(adapter.unarchive('wf-missing')).rejects.toThrow(
			'Workflow wf-missing not found or not accessible',
		);
	});

	describe('instance read-only mode', () => {
		it('blocks createFromWorkflowJSON when branchReadOnly is true', async () => {
			const { adapter } = createWorkflowAdapterForTests({ branchReadOnly: true });

			await expect(adapter.createFromWorkflowJSON(minimalWorkflowJSON)).rejects.toThrow(
				'Cannot modify workflows on a protected instance',
			);
		});

		it('blocks archive when branchReadOnly is true', async () => {
			const { adapter } = createWorkflowAdapterForTests({ branchReadOnly: true });

			await expect(adapter.archive('wf-1')).rejects.toThrow(
				'Cannot modify workflows on a protected instance',
			);
		});

		it('blocks unarchive when branchReadOnly is true', async () => {
			const { adapter } = createWorkflowAdapterForTests({ branchReadOnly: true });

			await expect(adapter.unarchive('wf-1')).rejects.toThrow(
				'Cannot modify workflows on a protected instance',
			);
		});
	});

	describe('parameter values hidden for the run', () => {
		const workflowWithParameters = {
			id: 'wf-1',
			name: 'Workflow',
			nodes: [
				{
					id: 'http-id',
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.2,
					position: [0, 0],
					parameters: { url: 'https://example.com' },
					credentials: { httpHeaderAuth: { id: 'credential-id', name: 'Credential' } },
				},
			],
			connections: {},
			settings: {},
		};

		it('redacts parameters on reads when the run hides them', async () => {
			const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests({
				runAllowSendingParameterValues: false,
			});
			mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue(workflowWithParameters);

			const result = await adapter.getAsWorkflowJSON('wf-1');

			expect(result.nodes[0].parameters).toEqual({});
			expect(result.nodes[0].credentials).toEqual(workflowWithParameters.nodes[0].credentials);
			expect(workflowWithParameters.nodes[0].parameters).toEqual({ url: 'https://example.com' });
		});

		it('includes parameters on reads when the run allows them, even if the env value is off', async () => {
			const { adapter, mockWorkflowFinderService } = createWorkflowAdapterForTests({
				allowSendingParameterValues: false,
				runAllowSendingParameterValues: true,
			});
			mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue(workflowWithParameters);

			const result = await adapter.getAsWorkflowJSON('wf-1');

			expect(result.nodes[0].parameters).toEqual({ url: 'https://example.com' });
		});

		it('blocks workflow writes without writing when the run hides parameters', async () => {
			const {
				adapter,
				mockWorkflowRepository,
				mockWorkflowCreationService,
				mockWorkflowService,
				mockWorkflowHistoryService,
			} = createWorkflowAdapterForTests({ runAllowSendingParameterValues: false });

			await expect(adapter.createFromWorkflowJSON(minimalWorkflowJSON)).rejects.toThrow(UserError);
			await expect(adapter.updateFromWorkflowJSON('wf-1', minimalWorkflowJSON)).rejects.toThrow(
				UserError,
			);
			await expect(adapter.restoreVersion?.('wf-1', 'v-1')).rejects.toThrow(UserError);

			expect(mockWorkflowRepository.save).not.toHaveBeenCalled();
			expect(mockWorkflowCreationService.createWorkflow).not.toHaveBeenCalled();
			expect(mockWorkflowService.update).not.toHaveBeenCalled();
			expect(mockWorkflowHistoryService.getVersion).not.toHaveBeenCalled();
		});
	});

	describe('editor write lock', () => {
		const lockWorkflow = (
			mockCollaborationService: ReturnType<typeof createMockCollaborationService>,
		) => {
			mockCollaborationService.ensureWorkflowEditable.mockRejectedValue(
				new LockedError('Cannot modify workflow while it is being edited by a user in the editor.'),
			);
		};

		it('reports a locked workflow as a WorkflowEditorLockedError instead of a response error', async () => {
			const { adapter, mockCollaborationService, mockWorkflowService } =
				createWorkflowAdapterForTests();
			lockWorkflow(mockCollaborationService);

			await expect(
				adapter.updateFromWorkflowJSON('wf-existing', minimalWorkflowJSON),
			).rejects.toThrow(WorkflowEditorLockedError);
			expect(mockWorkflowService.update).not.toHaveBeenCalled();
		});

		it('refuses to write when the lock cannot be checked, without claiming a lock', async () => {
			// Fail closed: an unreadable lock is no proof that nobody is editing.
			const { adapter, mockCollaborationService, mockWorkflowService } =
				createWorkflowAdapterForTests();
			const lookupFailure = new Error('collaboration cache is unreachable');
			mockCollaborationService.ensureWorkflowEditable.mockRejectedValue(lookupFailure);

			await expect(adapter.updateFromWorkflowJSON('wf-existing', minimalWorkflowJSON)).rejects.toBe(
				lookupFailure,
			);
			expect(mockWorkflowService.update).not.toHaveBeenCalled();
		});

		it('refuses to unpublish a locked workflow', async () => {
			const { adapter, mockCollaborationService, mockWorkflowService } =
				createWorkflowAdapterForTests();
			lockWorkflow(mockCollaborationService);

			await expect(adapter.unpublish('wf-1')).rejects.toThrow(WorkflowEditorLockedError);
			expect(mockWorkflowService.deactivateWorkflow).not.toHaveBeenCalled();
		});

		it('refuses to restore a version of a locked workflow', async () => {
			const { adapter, mockCollaborationService, mockWorkflowService } =
				createWorkflowAdapterForTests();
			lockWorkflow(mockCollaborationService);

			await expect(adapter.restoreVersion?.('wf-1', 'v-1')).rejects.toThrow(
				WorkflowEditorLockedError,
			);
			expect(mockWorkflowService.update).not.toHaveBeenCalled();
		});
	});

	describe('getPublishReviewBlock', () => {
		let guardSpy: MockInstance | undefined;

		afterEach(() => {
			guardSpy?.mockRestore();
			guardSpy = undefined;
		});

		it('returns the reason when the review rules refuse the draft', async () => {
			guardSpy = vi
				.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish')
				.mockRejectedValue(
					new WorkflowPublishBlockedError({ reason: 'review_required', versionId: 'version-id' }),
				);
			const { adapter } = createWorkflowAdapterForTests();

			await expect(adapter.getPublishReviewBlock?.('wf-new')).resolves.toBe('review_required');
			expect(guardSpy).toHaveBeenCalledWith('wf-new', { versionId: 'version-id' });
		});

		it('returns undefined when the review rules allow the version', async () => {
			guardSpy = vi
				.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish')
				.mockResolvedValue(undefined);
			const { adapter } = createWorkflowAdapterForTests();

			await expect(adapter.getPublishReviewBlock?.('wf-new', 'v-2')).resolves.toBeUndefined();
			expect(guardSpy).toHaveBeenCalledWith('wf-new', { versionId: 'v-2' });
		});

		it('does not check the version that is already live, as the publish does not', async () => {
			guardSpy = vi
				.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish')
				.mockRejectedValue(
					new WorkflowPublishBlockedError({ reason: 'review_required', versionId: 'version-id' }),
				);
			const { adapter, mockWorkflowFinderService, savedWorkflow } = createWorkflowAdapterForTests();
			mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
				...savedWorkflow,
				activeVersionId: 'version-id',
			});

			await expect(adapter.getPublishReviewBlock?.('wf-new')).resolves.toBeUndefined();
			expect(guardSpy).not.toHaveBeenCalled();
		});

		it('does not check an archived workflow, so the publish returns its archive error', async () => {
			guardSpy = vi
				.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish')
				.mockRejectedValue(
					new WorkflowPublishBlockedError({ reason: 'review_required', versionId: 'version-id' }),
				);
			const { adapter, mockWorkflowFinderService, savedWorkflow } = createWorkflowAdapterForTests();
			mockWorkflowFinderService.findWorkflowForUser.mockResolvedValue({
				...savedWorkflow,
				isArchived: true,
			});

			await expect(adapter.getPublishReviewBlock?.('wf-new')).resolves.toBeUndefined();
			expect(guardSpy).not.toHaveBeenCalled();
		});
	});

	describe('notifying open editors', () => {
		it('notifies after publishing', async () => {
			const { adapter, mockCollaborationService } = createWorkflowAdapterForTests();

			await adapter.publish('wf-1');

			expect(mockCollaborationService.broadcastWorkflowUpdate).toHaveBeenCalledWith(
				'wf-1',
				'user-1',
			);
		});

		it('notifies after unpublishing', async () => {
			const { adapter, mockCollaborationService } = createWorkflowAdapterForTests();

			await adapter.unpublish('wf-1');

			expect(mockCollaborationService.broadcastWorkflowUpdate).toHaveBeenCalledWith(
				'wf-1',
				'user-1',
			);
		});

		it('notifies after archiving', async () => {
			const { adapter, mockCollaborationService } = createWorkflowAdapterForTests();

			await adapter.archive('wf-1');

			expect(mockCollaborationService.broadcastWorkflowUpdate).toHaveBeenCalledWith(
				'wf-1',
				'user-1',
			);
		});

		it('notifies after restoring a version', async () => {
			const { adapter, mockCollaborationService, mockWorkflowHistoryService } =
				createWorkflowAdapterForTests();
			mockWorkflowHistoryService.getVersion.mockResolvedValue({
				versionId: 'v-1',
				nodes: [],
				connections: {},
				nodeGroups: [],
			});

			await adapter.restoreVersion?.('wf-1', 'v-1');

			expect(mockCollaborationService.broadcastWorkflowUpdate).toHaveBeenCalledWith(
				'wf-1',
				'user-1',
			);
		});

		it('restores the version-scoped settings of the version', async () => {
			const { adapter, mockWorkflowService, mockWorkflowHistoryService } =
				createWorkflowAdapterForTests();
			mockWorkflowHistoryService.getVersion.mockResolvedValue({
				versionId: 'v-1',
				nodes: [],
				connections: {},
				nodeGroups: [],
				settings: { engineType: 'v1' },
			});

			await adapter.restoreVersion?.('wf-1', 'v-1');

			expect(mockWorkflowService.update).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				'wf-1',
				expect.objectContaining({ restoredVersionSettings: { engineType: 'v1' } }),
			);
		});

		it('keeps a committed update when notifying open editors fails', async () => {
			const { adapter, mockCollaborationService, mockLogger } = createWorkflowAdapterForTests();
			mockCollaborationService.broadcastWorkflowUpdate.mockRejectedValue(new Error('push is down'));

			await expect(
				adapter.updateFromWorkflowJSON('wf-existing', minimalWorkflowJSON),
			).resolves.toMatchObject({ id: 'wf-new' });
			expect(mockLogger.warn).toHaveBeenCalledWith(
				'Failed to notify open editors of an AI workflow update',
				expect.objectContaining({ workflowId: 'wf-existing', error: 'push is down' }),
			);
		});
	});
});

// ---------------------------------------------------------------------------
// License-gated features
// ---------------------------------------------------------------------------

describe('license-gated features', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedUserHasScopes.mockResolvedValue(true);
	});

	describe('updateVersion (feat:namedVersions)', () => {
		it('is present on workflowService when licensed', () => {
			const { adapter } = createWorkflowAdapterForTests({ namedVersionsLicensed: true });

			expect(adapter.updateVersion).toBeDefined();
			expect(typeof adapter.updateVersion).toBe('function');
		});

		it('is absent on workflowService when not licensed', () => {
			const { adapter } = createWorkflowAdapterForTests({ namedVersionsLicensed: false });

			expect(adapter.updateVersion).toBeUndefined();
		});

		it('names the version as the Assistant', async () => {
			const { adapter, mockWorkflowHistoryService, mockUser } = createWorkflowAdapterForTests({
				namedVersionsLicensed: true,
			});

			await adapter.updateVersion?.('wf-1', 'v1', { name: 'Release' });

			expect(mockWorkflowHistoryService.updateVersionForUser).toHaveBeenCalledWith(
				mockUser,
				'wf-1',
				'v1',
				{ name: 'Release' },
				'n8n-ai',
			);
		});
	});

	describe('folders (feat:folders)', () => {
		it('includes folder methods on workspaceService when licensed', () => {
			const { context } = createWorkflowAdapterForTests({ foldersLicensed: true });

			expect(context.workspaceService!.listFolders).toBeDefined();
			expect(context.workspaceService!.createFolder).toBeDefined();
			expect(context.workspaceService!.deleteFolder).toBeDefined();
			expect(context.workspaceService!.moveWorkflowToFolder).toBeDefined();
		});

		it('omits folder methods on workspaceService when not licensed', () => {
			const { context } = createWorkflowAdapterForTests({ foldersLicensed: false });

			expect(context.workspaceService!.listFolders).toBeUndefined();
			expect(context.workspaceService!.createFolder).toBeUndefined();
			expect(context.workspaceService!.deleteFolder).toBeUndefined();
			expect(context.workspaceService!.moveWorkflowToFolder).toBeUndefined();
		});
	});

	describe('projects (quota:maxTeamProjects)', () => {
		// An admin reads every project on the instance, peer personal ones included.
		const accessibleProjects = [
			{ id: 'personal-project-id', name: 'Personal', type: 'personal' },
			{ id: 'team-project-id', name: 'Team', type: 'team' },
			{ id: 'p2', name: 'Other team', type: 'team' },
			{ id: 'peer-personal-id', name: 'Peer', type: 'personal' },
		];

		it('lists every accessible project when team projects are licensed', async () => {
			const { context, mockProjectService } = createWorkflowAdapterForTests({
				teamProjectsLicensed: true,
			});
			mockProjectService.getAccessibleProjects.mockResolvedValue(accessibleProjects);

			await expect(context.workspaceService!.listProjects()).resolves.toEqual(accessibleProjects);
		});

		it('lists only the personal and the bound project when team projects are not licensed', async () => {
			const { context, mockProjectService } = createWorkflowAdapterForTests({
				teamProjectsLicensed: false,
			});
			mockProjectService.getAccessibleProjects.mockResolvedValue(accessibleProjects);

			await expect(context.workspaceService!.listProjects()).resolves.toEqual([
				{ id: 'personal-project-id', name: 'Personal', type: 'personal' },
				{ id: 'team-project-id', name: 'Team', type: 'team' },
			]);
		});

		it('lists only the personal project when team projects are not licensed and no project is bound', async () => {
			const { context, mockProjectService } = createWorkflowAdapterForTests({
				teamProjectsLicensed: false,
				projectId: null,
			});
			mockProjectService.getAccessibleProjects.mockResolvedValue(accessibleProjects);

			await expect(context.workspaceService!.listProjects()).resolves.toEqual([
				{ id: 'personal-project-id', name: 'Personal', type: 'personal' },
			]);
		});
	});

	describe('licenseHints', () => {
		it('includes hints for unlicensed features', () => {
			const { context } = createWorkflowAdapterForTests({
				namedVersionsLicensed: false,
				foldersLicensed: false,
			});

			expect(context.licenseHints).toEqual(
				expect.arrayContaining([
					expect.stringContaining('Named workflow versions'),
					expect.stringContaining('Folders'),
				]),
			);
		});

		it('omits hints for licensed features', () => {
			const { context } = createWorkflowAdapterForTests({
				namedVersionsLicensed: true,
				foldersLicensed: true,
			});

			expect(context.licenseHints).toEqual([]);
		});

		it('only includes hints for unlicensed features', () => {
			const { context } = createWorkflowAdapterForTests({
				namedVersionsLicensed: true,
				foldersLicensed: false,
			});

			expect(context.licenseHints).toEqual([expect.stringContaining('Folders')]);
			expect(context.licenseHints).not.toEqual(
				expect.arrayContaining([expect.stringContaining('Named workflow versions')]),
			);
		});

		it('includes a hint when team projects are not licensed', () => {
			const { context } = createWorkflowAdapterForTests({
				namedVersionsLicensed: true,
				foldersLicensed: true,
				teamProjectsLicensed: false,
			});

			expect(context.licenseHints).toEqual([expect.stringContaining('Team projects')]);
		});

		describe('n8n API', () => {
			const allLicensed = { namedVersionsLicensed: true, foldersLicensed: true };

			it('includes a hint when the license disables the n8n API', () => {
				const { context } = createWorkflowAdapterForTests({
					...allLicensed,
					apiDisabledByLicense: true,
				});

				expect(context.licenseHints).toEqual([expect.stringContaining('n8n API')]);
			});

			it('omits the hint when the n8n API is available', () => {
				const { context } = createWorkflowAdapterForTests(allLicensed);

				expect(context.licenseHints).toEqual([]);
			});
		});
	});
});

// ---------------------------------------------------------------------------
// createExecutionAdapter – access control query
// ---------------------------------------------------------------------------

function createExecutionAdapterForTests(overrides?: { sharingEnabled?: boolean }) {
	const mockExecutionRepository = {
		findManyByRangeQuery: vi.fn().mockResolvedValue([]),
	};

	const mockRoleService = {
		rolesWithScope: vi.fn().mockImplementation(async (namespace: string) => {
			if (namespace === 'project') return ['project:editor'];
			if (namespace === 'workflow') return ['workflow:owner', 'workflow:editor'];
			return [];
		}),
	};

	const mockLicense = {
		isLicensed: vi.fn().mockReturnValue(false),
		isSharingEnabled: vi.fn().mockReturnValue(overrides?.sharingEnabled ?? false),
	};

	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	const service = new InstanceAiAdapterService(
		{ error: vi.fn(), scoped: vi.fn().mockReturnThis() } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[0],
		globalConfigStub(),
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[2],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[3],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[4],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[5],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[6],
		mockExecutionRepository as unknown as ExecutionRepository,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[8],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[9],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[10],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[11],
		{
			collectTypes: vi.fn().mockResolvedValue({ nodes: [], credentials: [] }),
		} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[12],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[13],
		{ n8nFolder: '/tmp' } as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[14],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[15],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[16],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[17],

		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[18],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[19],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[20],
		{
			isReadOnly: vi.fn().mockReturnValue(false),
		} as unknown as InstanceWriteAccessService,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[22],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[23],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[24],
		mockLicense as unknown as License,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[26],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[27],
		mockRoleService as unknown as RoleService,
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[29],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[30],
		mock<OutboundHttp>() as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[31],
		{ isEnabled: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[32],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[33],
		createMockCollaborationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[34],
		createMockWorkflowCreationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[35],
	);

	const adapter = service.createContext(mockUser).executionService;

	return {
		adapter,
		mockExecutionRepository,
		mockRoleService,
		mockLicense,
		mockUser,
	};
}

describe('createExecutionAdapter', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([true, false])(
		'passes scope-based sharingOptions to execution query (sharing licensed: %s)',
		async (sharingEnabled) => {
			const { adapter, mockExecutionRepository, mockUser } = createExecutionAdapterForTests({
				sharingEnabled,
			});

			await adapter.list();

			expect(mockExecutionRepository.findManyByRangeQuery).toHaveBeenCalledWith(
				expect.objectContaining({
					user: mockUser,
					sharingOptions: {
						scopes: ['execution:read'],
						projectRoles: ['project:editor'],
						workflowRoles: ['workflow:owner', 'workflow:editor'],
					},
				}),
			);
		},
	);

	it('does not pass accessibleWorkflowIds to execution query', async () => {
		const { adapter, mockExecutionRepository } = createExecutionAdapterForTests({
			sharingEnabled: true,
		});

		await adapter.list();

		const query = mockExecutionRepository.findManyByRangeQuery.mock.calls[0][0];
		expect(query).not.toHaveProperty('accessibleWorkflowIds');
	});
});

// ---------------------------------------------------------------------------
// resolveDataTableByIdOrName
// ---------------------------------------------------------------------------

describe('resolveDataTableByIdOrName', () => {
	type TableRecord = { id: string; name: string; projectId: string };

	function makeRepo(tables: TableRecord[]) {
		return {
			findOneBy: vi.fn(async (where: { id: string }) => {
				return tables.find((t) => t.id === where.id) ?? null;
			}),
			findBy: vi.fn(async (where: { name: string; projectId?: string }) => {
				return tables.filter(
					(t) => t.name === where.name && (!where.projectId || t.projectId === where.projectId),
				);
			}),
		};
	}

	function makeLogger() {
		return { warn: vi.fn() };
	}

	const table = { id: 'dt_uuid_123', name: 'kb_sources', projectId: 'proj_1' };

	it('returns hit on an id match without logging a warning', async () => {
		const repo = makeRepo([table]);
		const logger = makeLogger();

		const result = await resolveDataTableByIdOrName(repo, logger, 'dt_uuid_123');

		expect(result).toEqual({ kind: 'hit', table });
		expect(repo.findOneBy).toHaveBeenCalledWith({ id: 'dt_uuid_123' });
		expect(repo.findBy).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('falls back to name lookup when the id lookup misses, and warns', async () => {
		const repo = makeRepo([table]);
		const logger = makeLogger();

		const result = await resolveDataTableByIdOrName(repo, logger, 'kb_sources');

		expect(result).toEqual({ kind: 'hit', table });
		expect(repo.findOneBy).toHaveBeenCalledWith({ id: 'kb_sources' });
		expect(repo.findBy).toHaveBeenCalledWith({ name: 'kb_sources' });
		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn.mock.calls[0][0]).toMatch(/called with table name instead of id/);
		expect(logger.warn.mock.calls[0][1]).toEqual({
			passedValue: 'kb_sources',
			resolvedId: 'dt_uuid_123',
			projectId: 'proj_1',
		});
	});

	it('returns miss when neither id nor name matches', async () => {
		const repo = makeRepo([table]);
		const logger = makeLogger();

		const result = await resolveDataTableByIdOrName(repo, logger, 'does_not_exist');

		expect(result).toEqual({ kind: 'miss' });
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('filters id hits that fail the access filter', async () => {
		const repo = makeRepo([table]);
		const logger = makeLogger();

		const result = await resolveDataTableByIdOrName(repo, logger, 'dt_uuid_123', {
			accessFilter: async () => false,
		});

		expect(result).toEqual({ kind: 'miss' });
	});

	it('narrows the name lookup when projectIdFilter is provided', async () => {
		const repo = makeRepo([table, { id: 'dt_uuid_456', name: 'kb_sources', projectId: 'proj_2' }]);
		const logger = makeLogger();

		const result = await resolveDataTableByIdOrName(repo, logger, 'kb_sources', {
			projectIdFilter: 'proj_2',
		});

		expect(result.kind).toBe('hit');
		expect(repo.findBy).toHaveBeenCalledWith({ name: 'kb_sources', projectId: 'proj_2' });
		if (result.kind === 'hit') expect(result.table.id).toBe('dt_uuid_456');
	});

	it('returns ambiguous when multiple accessible candidates share a name', async () => {
		const twin = { id: 'dt_uuid_456', name: 'kb_sources', projectId: 'proj_2' };
		const repo = makeRepo([table, twin]);
		const logger = makeLogger();

		const result = await resolveDataTableByIdOrName(repo, logger, 'kb_sources', {
			accessFilter: async () => true,
		});

		expect(result.kind).toBe('ambiguous');
		if (result.kind === 'ambiguous') {
			expect(result.candidates).toHaveLength(2);
			expect(result.candidates.map((c) => c.projectId).sort()).toEqual(['proj_1', 'proj_2']);
		}
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('picks the single accessible candidate when ambiguity is resolved by access filter', async () => {
		const twin = { id: 'dt_uuid_456', name: 'kb_sources', projectId: 'proj_2' };
		const repo = makeRepo([table, twin]);
		const logger = makeLogger();

		const result = await resolveDataTableByIdOrName(repo, logger, 'kb_sources', {
			accessFilter: async (id) => id === 'dt_uuid_123',
		});

		expect(result.kind).toBe('hit');
		if (result.kind === 'hit') expect(result.table.id).toBe('dt_uuid_123');
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});
});

// ---------------------------------------------------------------------------
// createExecutionAdapter – run() forces save settings
// ---------------------------------------------------------------------------

/**
 * Node types for the run tests. A type whose name says "tool" describes an
 * `ai_tool` output, which is what `NodeHelpers.isTool` reads, so a step run on
 * one takes the same branch it takes in a real instance. A node the MCP
 * registry added is named for its server (`@n8n/mcp-registry.<slug>`) and says
 * "tool" nowhere, yet it describes an `ai_tool` output all the same.
 */
function runNodeTypesStub(): NodeTypesProxy {
	const nodeTypes = mock<NodeTypesProxy>();
	nodeTypes.getByNameAndVersion.mockImplementation(
		(type: string) =>
			({
				description: {
					name: type,
					outputs: [
						/tool/i.test(type) || type.startsWith('@n8n/mcp-registry.')
							? NodeConnectionTypes.AiTool
							: NodeConnectionTypes.Main,
					],
				},
			}) as never,
	);
	return nodeTypes;
}

function createRunAdapterForTests(
	workflow: Record<string, unknown>,
	options?: {
		activeExecution?: boolean;
		execution?: ReturnType<typeof makeExecution>;
		postExecutePromise?: Promise<unknown>;
		threadId?: string;
		pushRef?: string;
		queueMode?: boolean;
		allowSendingParameterValues?: boolean;
		nodeTypes?: NodeTypesProxy;
	},
) {
	const mockWorkflowFinderService = {
		findWorkflowForUser: vi.fn().mockResolvedValue(workflow),
	};

	const mockWorkflowRunner = {
		run: vi.fn().mockResolvedValue('exec-1'),
	};

	const mockActiveExecutions = {
		getPostExecutePromise: vi
			.fn()
			.mockReturnValue(options?.postExecutePromise ?? Promise.resolve()),
		has: vi.fn().mockReturnValue(options?.activeExecution ?? false),
		stopExecution: vi.fn(),
	};

	const mockExecutionRepository = {
		findSingleExecution: vi.fn().mockResolvedValue(options?.execution),
	};
	const mockExecutionPersistence = mock<ExecutionPersistence>();
	mockExecutionPersistence.findSingleExecution.mockResolvedValue(options?.execution as never);
	const engineV2Dispatcher = mock<EngineV2Dispatcher>();
	engineV2Dispatcher.routesToEngineV2.mockReturnValue(false);
	const ownershipService = mock<OwnershipService>();
	ownershipService.getWorkflowProjectCached.mockResolvedValue({
		id: 'project-1',
		name: 'Project One',
		type: 'team',
	} as Project);
	const getFromContainer = (token: unknown) => {
		if (token === EngineV2Dispatcher) return engineV2Dispatcher;
		if (token === OwnershipService) return ownershipService;
		return mockExecutionPersistence;
	};
	vi.spyOn(Container, 'get').mockImplementation(getFromContainer as typeof Container.get);
	const mockWorkflowHistoryService = { getVersion: vi.fn() };
	const mockTelemetry = { track: vi.fn() };
	const mockEventService = mock<EventService>();

	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	const service = new InstanceAiAdapterService(
		{ error: vi.fn(), scoped: vi.fn().mockReturnThis() } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[0],
		globalConfigStub({
			allowSendingParameterValues: options?.allowSendingParameterValues,
			queueMode: options?.queueMode,
		}),
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[2],
		mockWorkflowFinderService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[3],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[4],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[5],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[6],
		mockExecutionRepository as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[7],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[8],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[9],
		mockActiveExecutions as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[10],
		mockWorkflowRunner as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[11],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[12],
		(options?.nodeTypes ?? runNodeTypesStub()) as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[13],
		{ n8nFolder: '/tmp' } as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[14],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[15],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[16],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[17],

		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[18],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[19],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[20],
		{
			isReadOnly: vi.fn().mockReturnValue(false),
		} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[21],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[22],
		mockWorkflowHistoryService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[23],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[24],
		{ isLicensed: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[25],
		mockExecutionPersistence as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[26],
		mockEventService as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[27],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[28],
		mockTelemetry as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[29],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[30],
		mock<OutboundHttp>() as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[31],
		{ isEnabled: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[32],
		{} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[33],
		createMockCollaborationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[34],
		createMockWorkflowCreationService() as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[35],
	);

	const adapter = service.createContext(mockUser, {
		threadId: options?.threadId,
		pushRef: options?.pushRef,
	}).executionService;

	return {
		adapter,
		mockActiveExecutions,
		mockEventService,
		mockExecutionPersistence,
		mockTelemetry,
		mockWorkflowRunner,
		mockWorkflowHistoryService,
		getFromContainer,
		engineV2Dispatcher,
		ownershipService,
	};
}

/** Runs `fn` inside an active tool call span and returns that span once it ends. */
async function runInToolCallSpan(fn: () => Promise<unknown>) {
	const otel = OtelTestProvider.create({ withContextManager: true });
	try {
		await trace.getTracer('test').startActiveSpan('execute_tool run_workflow', async (span) => {
			try {
				await fn();
			} finally {
				span.end();
			}
		});
		const [span] = otel.getFinishedSpans();
		return span;
	} finally {
		await otel.shutdown();
	}
}

describe('createExecutionAdapter run()', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('links the started execution to the active tool call span', async () => {
		const { adapter } = createRunAdapterForTests(
			{ id: 'wf-1', name: 'My workflow', nodes: [] },
			{ execution: makeExecution({ status: 'success' }) },
		);

		const span = await runInToolCallSpan(async () => await adapter.run('wf-1'));

		expect(span.attributes).toMatchObject({
			'n8n.execution.id': 'exec-1',
			'n8n.workflow.id': 'wf-1',
		});
		expect(span.events.map(({ name }) => name)).toEqual(['workflow execution started']);
	});

	it('names the trigger whose output the caller injected', async () => {
		const { adapter } = createRunAdapterForTests(
			{
				id: 'wf-1',
				nodes: [
					{
						id: 'n1',
						name: 'Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 2,
						position: [0, 0],
					},
				],
				connections: {},
			},
			{ execution: makeExecution({ status: 'success' }) },
		);

		const injected = await adapter.run('wf-1', { body: { name: 'Ada' } });
		const pinned = await adapter.run('wf-1', undefined, {
			verificationPinData: { Webhook: [{ body: { name: 'Ada' } }] },
		});
		const live = await adapter.run('wf-1');

		expect(injected.injectedTriggerNodeName).toBe('Webhook');
		expect(pinned.injectedTriggerNodeName).toBe('Webhook');
		expect(live).not.toHaveProperty('injectedTriggerNodeName');
	});

	it('records the run in the audit log under the user', async () => {
		const { adapter, mockEventService, ownershipService } = createRunAdapterForTests(
			{ id: 'wf-1', name: 'My workflow', nodes: [] },
			{ execution: makeExecution({ status: 'success' }) },
		);

		await adapter.run('wf-1');

		expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('wf-1');
		expect(mockEventService.emit).toHaveBeenCalledWith('workflow-executed', {
			user: expect.objectContaining({ id: 'user-1' }),
			workflowId: 'wf-1',
			workflowName: 'My workflow',
			executionId: 'exec-1',
			projectId: 'project-1',
			projectName: 'Project One',
			source: 'assistant',
		});
	});

	it('reports workflow-pinned nodes on the run result', async () => {
		const { adapter } = createRunAdapterForTests(
			{
				id: 'wf-1',
				nodes: [],
				pinData: { 'Get Job Alert Emails': [{ json: { id: 'msg_1' } }] },
			},
			{ execution: makeExecution({ status: 'success' }) },
		);

		const result = await adapter.run('wf-1');

		expect(result.workflowPinnedNodeNames).toEqual(['Get Job Alert Emails']);
	});

	it('omits workflow-pinned nodes from the run result when the workflow has none', async () => {
		const { adapter } = createRunAdapterForTests(
			{ id: 'wf-1', nodes: [] },
			{ execution: makeExecution({ status: 'success' }) },
		);

		const result = await adapter.run('wf-1');

		expect(result).not.toHaveProperty('workflowPinnedNodeNames');
	});

	it('reports nodes whose output items carry file data', async () => {
		const fileTask = makeTaskData([{}]);
		fileTask.data!.main[0]![0].binary = { data: { data: 'aGk=', mimeType: 'text/plain' } };
		const { adapter } = createRunAdapterForTests(
			{ id: 'wf-1', nodes: [] },
			{
				execution: makeExecution({
					status: 'success',
					runData: { Trigger: [makeTaskData([{}])], 'Convert to File': [fileTask] },
				}),
				allowSendingParameterValues: true,
			},
		);

		const result = await adapter.run('wf-1');

		expect(result.binaryOutputNodeNames).toEqual(['Convert to File']);
	});

	describe('output files', () => {
		const runFileOutput = async (allowSendingParameterValues: boolean) => {
			const fileTask = makeTaskData([{}]);
			fileTask.data!.main[0]![0].binary = { data: { data: 'aGk=', mimeType: 'text/plain' } };
			const { adapter, mockExecutionPersistence } = createRunAdapterForTests(
				{ id: 'wf-1', nodes: [] },
				{
					execution: makeExecution({
						status: 'success',
						runData: { 'Convert to File': [fileTask] },
						lastNodeExecuted: 'Convert to File',
					}),
					allowSendingParameterValues,
				},
			);
			const storeOutputFile = vi.fn(async () => ({
				fileId: 'file-1',
				fileName: 'out.txt',
				mimeType: 'text/plain',
				sizeBytes: 2,
			}));
			const result = await adapter.run('wf-1', undefined, { storeOutputFile });
			return { result, storeOutputFile, mockExecutionPersistence };
		};

		it('stores the files of the last node', async () => {
			const { result, storeOutputFile, mockExecutionPersistence } = await runFileOutput(true);

			expect(storeOutputFile).toHaveBeenCalledTimes(1);
			expect(result.files).toEqual([expect.objectContaining({ fileId: 'file-1' })]);
			// The files come from the execution that the result read, without a second load.
			expect(mockExecutionPersistence.findSingleExecution).toHaveBeenCalledTimes(1);
		});

		it('stores no files when parameter values must not reach the model', async () => {
			const { result, storeOutputFile } = await runFileOutput(false);

			expect(storeOutputFile).not.toHaveBeenCalled();
			expect(result).not.toHaveProperty('files');
		});
	});

	it('does not start a run with files when the workflow has no trigger', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests(
			{ id: 'wf-1', nodes: [] },
			{ execution: makeExecution({ status: 'success' }) },
		);

		await expect(
			adapter.run('wf-1', undefined, {
				binary: { data: { data: 'filesystem-v2', id: 'filesystem-v2:a', mimeType: 'image/png' } },
			}),
		).rejects.toThrow('This workflow has no trigger node, so a run cannot take files');
		expect(mockWorkflowRunner.run).not.toHaveBeenCalled();
	});

	describe('binary data access of a run', () => {
		const conversationFileId = 'filesystem-v2:agents/assistant/attachments/file-1/binary_data/b1';
		const foreignId = 'filesystem-v2:workflows/other-wf/executions/9/binary_data/b2';
		const foreignBinary = { data: 'filesystem-v2', id: foreignId, mimeType: 'text/plain' };
		const triggerWorkflow = {
			id: 'wf-1',
			nodes: [
				{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0] },
			],
			connections: {},
			// Pin data can name any stored binary, so it must not get a grant.
			pinData: { Other: [{ json: {}, binary: { data: foreignBinary } }] },
		};

		it('grants the run exactly the files that the caller resolved', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests(triggerWorkflow, {
				execution: makeExecution({ status: 'success' }),
			});

			await adapter.run(
				'wf-1',
				// A binary in the input JSON comes from the model, so it must not get a grant.
				{ file: foreignBinary },
				{
					binary: {
						data: { data: 'filesystem-v2', id: conversationFileId, mimeType: 'text/plain' },
					},
				},
			);

			const runData = mockWorkflowRunner.run.mock.calls[0][0];
			expect(runData.binaryDataAccess).toEqual([conversationFileId]);
			expect(runData.executionData.binaryDataAccess).toEqual([conversationFileId]);
		});

		it('grants nothing to a run without files', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests(triggerWorkflow, {
				execution: makeExecution({ status: 'success' }),
			});

			await adapter.run('wf-1', { file: foreignBinary });

			const runData = mockWorkflowRunner.run.mock.calls[0][0];
			expect(runData.binaryDataAccess).toBeUndefined();
			expect(runData.executionData?.binaryDataAccess).toBeUndefined();
		});
	});

	it('forces save settings so the agent can read the result back', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			nodes: [],
			settings: {
				saveManualExecutions: false,
				saveDataSuccessExecution: 'none',
				saveDataErrorExecution: 'none',
				executionOrder: 'v1',
			},
		});

		await adapter.run('wf-1');

		expect(mockWorkflowRunner.run).toHaveBeenCalledTimes(1);
		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.workflowData.settings).toMatchObject({
			executionOrder: 'v1',
			saveManualExecutions: true,
			saveDataSuccessExecution: 'all',
			saveDataErrorExecution: 'all',
		});
	});

	it('marks a trigger-mode run as awaited so a worker never parks it at shutdown', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			nodes: [
				{
					id: 'n1',
					name: 'Schedule',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1,
					position: [0, 0],
				},
			],
			connections: {},
		});

		await adapter.run('wf-1');

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.executionMode).toBe('trigger');
		expect(runData.callerAwaitsOutcome).toBe('completion');
	});

	it('records the user who asked for a trigger-mode run as its starter', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			nodes: [
				{
					id: 'n1',
					name: 'Schedule',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1,
					position: [0, 0],
				},
			],
			connections: {},
		});

		await adapter.run('wf-1');

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.executionMode).toBe('trigger');
		expect(runData.triggerUserId).toBe('user-1');
	});

	it('still applies overrides when the workflow has no settings', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			nodes: [],
		});

		await adapter.run('wf-1');

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.workflowData.settings).toEqual({
			saveManualExecutions: true,
			saveDataSuccessExecution: 'all',
			saveDataErrorExecution: 'all',
			executionTimeout: 300,
		});
	});

	it('bounds the execution inside the engine with the wait budget, capped at the max', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			nodes: [],
		});

		await adapter.run('wf-1', undefined, { timeout: 60_000 });
		await adapter.run('wf-1', undefined, { timeout: 60 * 60 * 1000 });

		const [firstRun, secondRun] = mockWorkflowRunner.run.mock.calls.map((call) => call[0]);
		expect(firstRun.workflowData.settings?.executionTimeout).toBe(60);
		expect(secondRun.workflowData.settings?.executionTimeout).toBe(600);
	});

	it('omits the listed connections on the ephemeral run copy only', async () => {
		const workflow = {
			id: 'wf-1',
			nodes: [],
			connections: {
				Revise: { main: [[{ node: 'Format', type: 'main', index: 0 }]] },
				Format: { main: [[{ node: 'Gate', type: 'main', index: 0 }]] },
			},
		};
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests(workflow);

		await adapter.run('wf-1', undefined, {
			omitConnections: [{ source: 'Revise', target: 'Format' }],
		});

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.workflowData.connections.Revise.main).toEqual([[]]);
		expect(runData.workflowData.connections.Format.main).toEqual([
			[{ node: 'Gate', type: 'main', index: 0 }],
		]);
		// The saved workflow object is untouched.
		expect(workflow.connections.Revise.main).toEqual([
			[{ node: 'Format', type: 'main', index: 0 }],
		]);
	});

	it('attaches Instance AI execution telemetry metadata to workflow runs', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			nodes: [
				{
					id: 'node-1',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					parameters: {},
					position: [0, 0],
				},
			],
			pinData: {
				Existing: [{ json: { id: 'existing' } }],
			},
		});

		await adapter.run(
			'wf-1',
			{ id: 'input' },
			{
				verificationPinData: {
					Mocked: [{ id: 'mocked' }],
				},
			},
		);

		const runData = mockWorkflowRunner.run.mock.calls[0][0];

		expect(runData.source).toBe('instance_ai');
		expect(runData.telemetryMetadata).toEqual({
			mockDataSources: ['trigger_input', 'verification_pin_data', 'workflow_pin_data'],
		});
	});

	it('removes unreached verification pin data from persisted executions without deleting workflow pins', async () => {
		const workflowPinData = {
			'User Pinned Node': [{ json: { source: 'workflow' } }],
			'Shared Pin Node': [{ json: { source: 'workflow' } }],
		};
		const executionPinData = {
			'Get Berlin Forecast': [{ json: { daily: { precipitation_sum: [0] } } }],
			'Send Rain Alert': [{ json: {} }],
			'User Pinned Node': [{ json: { source: 'workflow' } }],
			'Shared Pin Node': [{ json: { source: 'verification' } }],
		};
		const { adapter, mockExecutionPersistence } = createRunAdapterForTests(
			{
				id: 'wf-1',
				nodes: [],
				pinData: workflowPinData,
			},
			{
				execution: makeExecution({
					status: 'success',
					runData: {
						'Get Berlin Forecast': [makeTaskData([{ daily: { precipitation_sum: [0] } }])],
					},
					pinData: executionPinData,
				}),
			},
		);

		await adapter.run('wf-1', undefined, {
			verificationPinData: {
				'Get Berlin Forecast': [{ daily: { precipitation_sum: [0] } }],
				'Send Rain Alert': [{}],
				'Shared Pin Node': [{ source: 'verification' }],
			},
		});

		expect(mockExecutionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
		expect(mockExecutionPersistence.updateExistingExecution).toHaveBeenCalledWith('exec-1', {
			data: expect.objectContaining({
				resultData: expect.objectContaining({
					pinData: {
						'Get Berlin Forecast': [{ json: { daily: { precipitation_sum: [0] } } }],
						'User Pinned Node': [{ json: { source: 'workflow' } }],
						'Shared Pin Node': [{ json: { source: 'workflow' } }],
					},
				}),
			}),
		});
	});

	it('tracks workflow id and success status when a builder execution finishes', async () => {
		const { adapter, mockTelemetry } = createRunAdapterForTests(
			{
				id: 'wf-1',
				nodes: [],
			},
			{
				execution: makeExecution({ status: 'success' }),
				threadId: 'thread-1',
			},
		);

		await adapter.run('wf-1');

		expect(mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			{
				user_id: 'user-1',
				thread_id: 'thread-1',
				workflow_id: 'wf-1',
				executed_by: 'ai',
				pinned_node_count: 0,
				exec_type: 'manual',
				run_kind: 'execution',
				status: 'success',
			},
		);
	});

	describe('a builder verification run', () => {
		const webhookWorkflow = {
			id: 'wf-1',
			nodes: [
				{
					id: 'n1',
					name: 'Webhook',
					type: 'n8n-nodes-base.webhook',
					typeVersion: 2,
					position: [0, 0],
				},
			],
			connections: {},
		};

		it('is tracked apart from a user-requested run of the same workflow', async () => {
			const { adapter, mockTelemetry } = createRunAdapterForTests(webhookWorkflow, {
				execution: makeExecution({ status: 'success' }),
				threadId: 'thread-1',
			});

			await adapter.run('wf-1', undefined, {
				isVerificationRun: true,
				verificationPinData: { Webhook: [{ body: { name: 'Ada' } }] },
			});
			await adapter.run('wf-1', { body: { name: 'Ada' } });

			const tracked = mockTelemetry.track.mock.calls
				.filter(([event]) => event === TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW)
				.map(([, properties]) => properties);
			expect(tracked).toEqual([
				expect.objectContaining({ exec_type: 'webhook', run_kind: 'verification' }),
				expect.objectContaining({ exec_type: 'webhook', run_kind: 'execution' }),
			]);
		});

		it('is tracked as a verification run when it fails to launch', async () => {
			const { adapter, mockTelemetry, mockWorkflowRunner } = createRunAdapterForTests(
				webhookWorkflow,
				{ threadId: 'thread-1' },
			);
			mockWorkflowRunner.run.mockRejectedValueOnce(new Error('Failed to launch'));

			await expect(adapter.run('wf-1', undefined, { isVerificationRun: true })).rejects.toThrow(
				'Failed to launch',
			);

			expect(mockTelemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
				expect.objectContaining({ run_kind: 'verification', status: 'error' }),
			);
		});
	});

	it('tracks error status without the error text when a builder execution fails', async () => {
		const { adapter, mockTelemetry } = createRunAdapterForTests(
			{ id: 'wf-1', nodes: [] },
			{
				execution: makeExecution({ status: 'error', error: { message: 'boom' } }),
				threadId: 'thread-1',
			},
		);

		await adapter.run('wf-1');

		expect(mockTelemetry.track.mock.calls).toStrictEqual([
			[
				TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
				{
					user_id: 'user-1',
					thread_id: 'thread-1',
					workflow_id: 'wf-1',
					executed_by: 'ai',
					pinned_node_count: 0,
					exec_type: 'manual',
					run_kind: 'execution',
					status: 'error',
				},
			],
		]);
	});

	it('tracks timeout cancellation as an error status', async () => {
		const { adapter, mockActiveExecutions, mockTelemetry } = createRunAdapterForTests(
			{
				id: 'wf-1',
				nodes: [],
			},
			{
				activeExecution: true,
				postExecutePromise: new Promise(() => {}),
				threadId: 'thread-1',
			},
		);

		await expect(adapter.run('wf-1', undefined, { timeout: 1 })).resolves.toMatchObject({
			status: 'error',
			error: 'Execution timed out after 1ms and was cancelled',
			cancelled: true,
		});

		expect(mockActiveExecutions.stopExecution).toHaveBeenCalledWith(
			'exec-1',
			expect.objectContaining({ name: 'TimeoutExecutionCancelledError' }),
		);
		expect(mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			expect.objectContaining({
				workflow_id: 'wf-1',
				status: 'error',
			}),
		);
	});

	it('tracks abort cancellation as a manual cancel, not a timeout', async () => {
		const { adapter, mockActiveExecutions, mockTelemetry } = createRunAdapterForTests(
			{
				id: 'wf-1',
				nodes: [],
			},
			{
				activeExecution: true,
				postExecutePromise: new Promise(() => {}),
				threadId: 'thread-1',
			},
		);
		const abortController = new AbortController();

		const runPromise = adapter.run('wf-1', undefined, {
			timeout: 60_000,
			abortSignal: abortController.signal,
		});
		abortController.abort();

		await expect(runPromise).resolves.toMatchObject({
			status: 'error',
			error: 'Execution was cancelled',
			cancelled: true,
		});

		expect(mockActiveExecutions.stopExecution).toHaveBeenCalledWith(
			'exec-1',
			expect.objectContaining({ name: 'ManualExecutionCancelledError' }),
		);
		expect(mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			expect.objectContaining({
				workflow_id: 'wf-1',
				status: 'error',
			}),
		);
	});

	it('tracks error status when an execution fails to launch', async () => {
		const { adapter, mockTelemetry, mockWorkflowRunner } = createRunAdapterForTests(
			{
				id: 'wf-1',
				nodes: [],
			},
			{
				threadId: 'thread-1',
			},
		);

		const launchError = new Error('Failed to run workflow due to missing execution data');
		mockWorkflowRunner.run.mockRejectedValueOnce(launchError);

		await expect(adapter.run('wf-1')).rejects.toThrow(launchError);

		expect(mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			expect.objectContaining({
				workflow_id: 'wf-1',
				status: 'error',
			}),
		);
	});

	it('populates runnable executionData for a trigger run with no input', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			nodes: [
				{
					id: 'node-1',
					name: 'Schedule Trigger',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1,
					parameters: {},
					position: [0, 0],
				},
			],
		});

		await adapter.run('wf-1');

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.executionMode).toBe('trigger');
		// The execution must be serializable for queue mode and directly runnable
		// in regular mode, where WorkflowRunner uses this stack immediately.
		expect(runData.executionData).toBeDefined();
		const firstStackItem = runData.executionData?.executionData?.nodeExecutionStack[0];
		expect(firstStackItem?.node.name).toBe('Schedule Trigger');
		expect(firstStackItem?.data.main[0]?.[0]?.json).toEqual({});
	});

	describe('trigger selection', () => {
		const triggerNode = (
			name: string,
			overrides?: { type?: string; disabled?: boolean },
		): INode => ({
			...makeNode(name, overrides?.type ?? 'n8n-nodes-base.scheduleTrigger'),
			...(overrides?.disabled ? { disabled: true } : {}),
		});

		const startedFrom = (mockWorkflowRunner: { run: Mock }) =>
			mockWorkflowRunner.run.mock.calls[0][0].triggerToStartFrom?.name;

		it('starts from the named trigger instead of the first one', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [triggerNode('Daily 8am'), triggerNode('Weekly 5pm')],
			});

			await adapter.run('wf-1', undefined, { triggerNodeName: 'Weekly 5pm' });

			expect(startedFrom(mockWorkflowRunner)).toBe('Weekly 5pm');
		});

		it('starts from the selected webhook and preserves its request envelope', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [
					triggerNode('Daily 8am'),
					triggerNode('Incoming Order', { type: 'n8n-nodes-base.webhook' }),
				],
			});
			const inputData = {
				body: { orderId: 'order-1', price: '12' },
				query: { source: 'checkout' },
				headers: { 'x-request-id': 'request-1' },
				params: { shop: 'shop-1' },
			};

			await adapter.run('wf-1', inputData, {
				triggerNodeName: 'Incoming Order',
				isVerificationRun: true,
			});

			const runData = mockWorkflowRunner.run.mock.calls[0][0];
			expect(runData.executionMode).toBe('webhook');
			expect(runData.startNodes).toEqual([{ name: 'Incoming Order', sourceData: null }]);
			expect(runData.pinData).toEqual({ 'Incoming Order': [{ json: inputData }] });
			const firstStackItem = runData.executionData?.executionData?.nodeExecutionStack[0];
			expect(firstStackItem?.node.name).toBe('Incoming Order');
			expect(firstStackItem?.data.main[0]).toEqual([{ json: inputData }]);
		});

		it('auto-detects the first trigger when none is named', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [triggerNode('Daily 8am'), triggerNode('Weekly 5pm')],
			});

			await adapter.run('wf-1');

			expect(startedFrom(mockWorkflowRunner)).toBe('Daily 8am');
		});

		it('skips a disabled trigger when auto-detecting', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [triggerNode('Daily 8am', { disabled: true }), triggerNode('Weekly 5pm')],
			});

			await adapter.run('wf-1');

			expect(startedFrom(mockWorkflowRunner)).toBe('Weekly 5pm');
		});

		it('falls back to a disabled trigger when every trigger is disabled', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [
					triggerNode('Daily 8am', { disabled: true }),
					triggerNode('Weekly 5pm', { disabled: true }),
				],
			});

			await adapter.run('wf-1');

			expect(startedFrom(mockWorkflowRunner)).toBe('Daily 8am');
		});

		it('prefers a known trigger type over an unknown one earlier in the node list', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [
					triggerNode('On Interval', { type: 'n8n-nodes-base.cron' }),
					triggerNode('On Chat Message', { type: '@n8n/n8n-nodes-langchain.chatTrigger' }),
				],
			});

			await adapter.run('wf-1');

			expect(startedFrom(mockWorkflowRunner)).toBe('On Chat Message');
		});

		it('rejects an unknown trigger name instead of running a different branch', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [triggerNode('Daily 8am'), triggerNode('Weekly 5pm')],
			});

			await expect(
				adapter.run('wf-1', undefined, { triggerNodeName: 'Weekly 5PM' }),
			).rejects.toThrow(/Weekly 5PM.*Daily 8am.*Weekly 5pm/s);
			expect(mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		it('rejects an empty trigger name instead of silently auto-detecting', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [triggerNode('Daily 8am'), triggerNode('Weekly 5pm')],
			});

			await expect(adapter.run('wf-1', undefined, { triggerNodeName: '' })).rejects.toThrow(
				/Daily 8am.*Weekly 5pm/s,
			);
			expect(mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		it('rejects a named node that is not a trigger', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
				id: 'wf-1',
				nodes: [
					triggerNode('Daily 8am'),
					triggerNode('Compute Daily', { type: 'n8n-nodes-base.code' }),
				],
			});

			await expect(
				adapter.run('wf-1', undefined, { triggerNodeName: 'Compute Daily' }),
			).rejects.toThrow(/Compute Daily/);
			expect(mockWorkflowRunner.run).not.toHaveBeenCalled();
		});
	});

	it('opts a verification run out of the error workflow, on the main process and on a worker', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			settings: { errorWorkflow: 'error-wf-1' },
			nodes: [
				{
					id: 'node-1',
					name: 'Schedule Trigger',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1,
					parameters: {},
					position: [0, 0],
				},
			],
		});

		await adapter.run('wf-1', undefined, { isVerificationRun: true });

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		// A trigger-mode run is a production execution as far as the lifecycle
		// hooks are concerned, so the opt-out is what keeps a failed build attempt
		// from paging the user's error workflow.
		expect(runData.executionMode).toBe('trigger');
		expect(runData.suppressErrorWorkflow).toBe(true);
		// Queue mode rebuilds the run from persisted execution data.
		expect(runData.executionData?.manualData?.suppressErrorWorkflow).toBe(true);
	});

	describe('time-based Wait nodes', () => {
		const workflowWithWaits = () => ({
			id: 'wf-1',
			nodes: [
				{
					id: 'node-1',
					name: 'Schedule Trigger',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1,
					parameters: {},
					position: [0, 0],
				},
				{
					id: 'node-2',
					name: 'Wait Before Retry',
					type: 'n8n-nodes-base.wait',
					typeVersion: 1.1,
					parameters: { resume: 'timeInterval', amount: 15, unit: 'seconds' },
					position: [200, 0],
				},
				{
					id: 'node-3',
					name: 'Wait For Approval',
					type: 'n8n-nodes-base.wait',
					typeVersion: 1.1,
					parameters: { resume: 'webhook' },
					position: [400, 0],
				},
				{
					id: 'node-4',
					name: 'Wait On Other Branch',
					type: 'n8n-nodes-base.wait',
					typeVersion: 1.1,
					parameters: { resume: 'timeInterval', amount: 30, unit: 'seconds' },
					position: [400, 200],
				},
			],
		});

		const waitParameters = (nodes: INode[], name: string) =>
			nodes.find((node) => node.name === name)?.parameters;

		it('runs time-based waits without the delay in a verification run and reports them', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests(workflowWithWaits(), {
				execution: makeExecution({
					status: 'success',
					runData: {
						'Schedule Trigger': [makeTaskData([{ ok: true }])],
						'Wait Before Retry': [makeTaskData([{ ok: true }])],
					},
				}),
			});

			const result = await adapter.run('wf-1', undefined, { isVerificationRun: true });

			const { nodes } = mockWorkflowRunner.run.mock.calls[0][0].workflowData;
			expect(waitParameters(nodes, 'Wait Before Retry')).toMatchObject({ amount: 0 });
			expect(waitParameters(nodes, 'Wait For Approval')).toEqual({ resume: 'webhook' });
			// The wait on the unreached branch is rewritten too, but the run did not reach it.
			expect(waitParameters(nodes, 'Wait On Other Branch')).toMatchObject({ amount: 0 });
			expect(result.executedNodeNames).toContain('Wait Before Retry');
			expect(result.skippedWaitNodeNames).toEqual(['Wait Before Retry']);
		});

		it('keeps the real wait duration in a run the user asked for', async () => {
			const { adapter, mockWorkflowRunner } = createRunAdapterForTests(workflowWithWaits(), {
				execution: makeExecution({ status: 'success' }),
			});

			const result = await adapter.run('wf-1');

			const { nodes } = mockWorkflowRunner.run.mock.calls[0][0].workflowData;
			expect(waitParameters(nodes, 'Wait Before Retry')).toMatchObject({ amount: 15 });
			expect(result).not.toHaveProperty('skippedWaitNodeNames');
		});
	});

	it('leaves the error workflow enabled for a run the user asked for', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests({
			id: 'wf-1',
			settings: { errorWorkflow: 'error-wf-1' },
			nodes: [
				{
					id: 'node-1',
					name: 'Schedule Trigger',
					type: 'n8n-nodes-base.scheduleTrigger',
					typeVersion: 1,
					parameters: {},
					position: [0, 0],
				},
			],
		});

		await adapter.run('wf-1');

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.suppressErrorWorkflow).toBeUndefined();
		expect(runData.executionData?.manualData?.suppressErrorWorkflow).toBeUndefined();
		// The user's setting is never stripped from the run itself.
		expect(runData.workflowData.settings?.errorWorkflow).toBe('error-wf-1');
	});

	it('opts a run the credential check refuses out of the error workflow, and names the reason', async () => {
		const scheduleNode = {
			id: 'node-1',
			name: 'Schedule Trigger',
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1,
			parameters: {},
			position: [0, 0],
		};
		const { adapter, mockWorkflowRunner, getFromContainer, mockTelemetry } =
			createRunAdapterForTests(
				{ id: 'wf-1', settings: { errorWorkflow: 'error-wf-1' }, nodes: [scheduleNode] },
				{
					execution: makeExecution({
						status: 'error',
						runData: {
							'Schedule Trigger': [
								{ ...makeTaskData([]), redactedError: { type: undefined } } as unknown as ITaskData,
							],
						},
					}),
					threadId: 'thread-1',
				},
			);
		const checker = mock<CredentialsPermissionChecker>();
		checker.check.mockRejectedValue(
			Object.assign(
				new UserError('Node "Schedule Trigger" uses the credential "Bot", which you cannot use', {
					description: 'Ask its owner to share this credential with you.',
				}),
				{ node: scheduleNode },
			),
		);
		vi.mocked(Container.get).mockImplementation(((token: unknown) =>
			token === CredentialsPermissionChecker
				? checker
				: getFromContainer(token)) as typeof Container.get);

		const result = await adapter.run('wf-1');

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		expect(checker.check).toHaveBeenCalledWith('wf-1', [scheduleNode], 'user-1');
		expect(runData.executionMode).toBe('trigger');
		expect(runData.suppressErrorWorkflow).toBe(true);
		expect(runData.executionData?.manualData?.suppressErrorWorkflow).toBe(true);
		const reason =
			'Node "Schedule Trigger" uses the credential "Bot", which you cannot use. Ask its owner to share this credential with you.';
		expect(result.error).toBe(reason);
		expect(result.nodeErrors).toEqual([{ nodeName: 'Schedule Trigger', message: reason }]);
		// Redaction strips the saved reason, so telemetry gets it from the check.
		expect(mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			expect.objectContaining({
				status: 'error',
			}),
		);
	});

	it('refuses a run the user cannot make through their own access, before it starts', async () => {
		const node = { id: 'n1', name: 'Send', type: 'n8n-nodes-base.slack', typeVersion: 1 };
		const { adapter, mockWorkflowRunner, getFromContainer, mockTelemetry } =
			createRunAdapterForTests({ id: 'wf-1', nodes: [node] }, { threadId: 'thread-1' });
		const checker = mock<CredentialsPermissionChecker>();
		const message = 'Node "Send" uses the credential "Bot", which you cannot use';
		const description = 'Ask an admin of the project "Team" to share this credential with you.';
		checker.checkForUser.mockRejectedValue(new UserError(message, { description }));
		vi.mocked(Container.get).mockImplementation(((token: unknown) =>
			token === CredentialsPermissionChecker
				? checker
				: getFromContainer(token)) as typeof Container.get);

		await expect(adapter.run('wf-1')).resolves.toEqual({
			executionId: '',
			status: 'error',
			error: `${message}. ${description}`,
		});
		expect(checker.checkForUser).toHaveBeenCalledWith('user-1', [node], {
			ignoreGlobalUseScope: true,
		});
		expect(mockWorkflowRunner.run).not.toHaveBeenCalled();
		expect(mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			expect.objectContaining({ status: 'error' }),
		);
	});

	it('wraps manual metadata into executionData in queue mode so the worker can run it', async () => {
		const { adapter, mockWorkflowRunner } = createRunAdapterForTests(
			{
				id: 'wf-1',
				// No trigger node: the adapter sets neither startNodes nor executionData,
				// so an offloaded worker would receive an execution with no run data.
				nodes: [
					{
						id: 'n1',
						name: 'Set',
						type: 'n8n-nodes-base.set',
						typeVersion: 3,
						position: [0, 0],
						parameters: {},
					},
				],
				settings: { executionOrder: 'v1' },
			},
			{ queueMode: true, execution: makeExecution({ status: 'success' }) },
		);

		await adapter.run('wf-1');

		const runData = mockWorkflowRunner.run.mock.calls[0][0];
		// Offloaded workers reconstruct the run from execution.data (= runData.executionData).
		// Without this wrapping it is undefined and job-processor throws "without run data".
		expect(runData.executionData).toBeDefined();
		expect(runData.executionData?.manualData?.userId).toBe('user-1');
	});
});

function createAdapterWithGatewayMock(
	getGatewayConfig: Mock,
	overrides?: {
		credentialsService?: unknown;
		telemetry?: unknown;
		enabled?: boolean;
		settingsService?: unknown;
		getWallet?: Mock;
		instanceContext?: InstanceContextService;
		aiPreferenceService?: unknown;
		logger?: unknown;
		diagnosticsEnabled?: boolean;
		activityLogEnabled?: boolean;
	},
): InstanceAiAdapterService {
	const aiGatewayService = {
		getGatewayConfig,
		isEnabled: vi.fn().mockReturnValue(overrides?.enabled !== false),
		getWallet: overrides?.getWallet ?? vi.fn(),
		assertEnabled: vi.fn().mockImplementation(() => {
			if (overrides?.enabled === false) throw new Error('n8n Connect is disabled');
		}),
	};
	const args = Array.from(
		{ length: 34 },
		() => ({}) as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[number],
	);
	args[0] = (overrides?.logger ?? {
		error: vi.fn(),
		warn: vi.fn(),
		scoped: vi.fn().mockReturnThis(),
	}) as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[0];
	args[1] = globalConfigStub({
		diagnosticsEnabled: overrides?.diagnosticsEnabled,
		activityLogEnabled: overrides?.activityLogEnabled,
	});
	if (overrides?.credentialsService) {
		args[8] = overrides.credentialsService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[8];
	}
	args[12] = {} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[12];
	args[14] = { staticCacheDir: '/tmp', n8nFolder: '/tmp' } as unknown as ConstructorParameters<
		typeof InstanceAiAdapterService
	>[14];
	args[21] = {
		isReadOnly: vi.fn().mockReturnValue(false),
	} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[21];
	if (overrides?.settingsService) {
		args[22] = overrides.settingsService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[22];
	}
	args[25] = {
		isLicensed: vi.fn().mockReturnValue(true),
	} as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[25];
	args[29] = (overrides?.telemetry ?? {
		track: vi.fn(),
	}) as unknown as ConstructorParameters<typeof InstanceAiAdapterService>[29];
	args[31] = mock<OutboundHttp>() as unknown as ConstructorParameters<
		typeof InstanceAiAdapterService
	>[31];
	args[32] = aiGatewayService as unknown as ConstructorParameters<
		typeof InstanceAiAdapterService
	>[32];
	args[42] = overrides?.instanceContext;
	if (overrides?.aiPreferenceService) {
		// Last constructor parameter — extending the array beyond index 33 leaves
		// every index in between as an unassigned (undefined) hole, same as when
		// this override is not given.
		args[45] = overrides.aiPreferenceService as unknown as ConstructorParameters<
			typeof InstanceAiAdapterService
		>[45];
	}
	return new InstanceAiAdapterService(
		...(args as ConstructorParameters<typeof InstanceAiAdapterService>),
	);
}

describe('createContext activity gate', () => {
	const user = mock<User>({ id: 'user-1' });
	const instanceContext = mock<InstanceContextService>();

	it.each([true, false, undefined])('uses the shared instance gate: %s', (enabled) => {
		const service = createAdapterWithGatewayMock(vi.fn(), { instanceContext });
		const context = service.createContext(user, { instanceContextEnabled: enabled });

		expect(context.activityService !== undefined).toBe(enabled === true);
	});
});

describe('createExecutionAdapter runStep()', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	const chainWorkflow = {
		id: 'wf-1',
		versionId: 'v-current',
		nodes: [
			{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0] },
			{ name: 'Fetch', type: 'n8n-nodes-base.httpRequest', typeVersion: 1, position: [1, 0] },
			{ name: 'Send', type: 'n8n-nodes-base.slack', typeVersion: 1, position: [2, 0] },
		],
		connections: {
			Trigger: { main: [[{ node: 'Fetch', type: 'main', index: 0 }]] },
			Fetch: { main: [[{ node: 'Send', type: 'main', index: 0 }]] },
		},
	};

	type StepOptions = {
		reuseExecutionId?: string;
		mockInput?: Array<{
			json: Record<string, unknown>;
			binary?: Record<string, { id?: string; data: string; mimeType: string }>;
		}>;
		toolArguments?: Record<string, unknown> | string;
		versionId?: string;
		timeout?: number;
	};

	async function runStepOn(
		workflow: Record<string, unknown>,
		nodeName: string,
		options?: StepOptions,
		harnessOptions?: Parameters<typeof createRunAdapterForTests>[1],
	) {
		const harness = createRunAdapterForTests(workflow, {
			execution: makeExecution({ status: 'success' }),
			...harnessOptions,
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;
		const result = await runStep('wf-1', nodeName, options);
		return { ...harness, result, runData: harness.mockWorkflowRunner.run.mock.calls[0]?.[0] };
	}

	it('runs the chain up to the target when given no input', async () => {
		const { runData, result } = await runStepOn(chainWorkflow, 'Send');

		expect(runData.destinationNode).toEqual({ nodeName: 'Send', mode: 'inclusive' });
		// `runManually` routes a partial execution on `runData` being set, so the
		// chain path depends on it staying undefined.
		expect(runData.runData).toBeUndefined();
		expect(result.inputMode).toBe('chain');
		expect(result.mockedNodeNames).toEqual([]);
	});

	it('records the step run in the audit log under the user', async () => {
		const { mockEventService } = await runStepOn(chainWorkflow, 'Send');

		expect(mockEventService.emit).toHaveBeenCalledWith(
			'workflow-executed',
			expect.objectContaining({
				user: expect.objectContaining({ id: 'user-1' }),
				workflowId: 'wf-1',
				executionId: 'exec-1',
				projectId: 'project-1',
				source: 'assistant',
			}),
		);
	});

	it('always runs in manual mode, because pin data is dropped in any other mode', async () => {
		const { runData } = await runStepOn(chainWorkflow, 'Send');

		expect(runData.executionMode).toBe('manual');
	});

	it('forces save settings and bounds the engine with the wait budget', async () => {
		const { runData } = await runStepOn(chainWorkflow, 'Send', { timeout: 60_000 });

		expect(runData.workflowData.settings).toMatchObject({
			saveManualExecutions: true,
			saveDataSuccessExecution: 'all',
			saveDataErrorExecution: 'all',
			executionTimeout: 60,
		});
	});

	it('mocks the path above the target when given mock input', async () => {
		const { runData, result } = await runStepOn(chainWorkflow, 'Send', {
			mockInput: [{ json: { text: 'hello' } }],
		});

		expect(runData.runData.Fetch[0].data.main[0]).toEqual([{ json: { text: 'hello' } }]);
		expect(runData.runData.Trigger[0].data.main[0]).toEqual([{ json: {} }]);
		expect(runData.runData.Send).toBeUndefined();
		expect(runData.dirtyNodeNames).toEqual(['Send']);
		expect(result.inputMode).toBe('mocked');
		expect(result.mockedNodeNames.sort()).toEqual(['Fetch', 'Trigger']);
	});

	it('replays a past execution and re-runs only the target', async () => {
		const priorRunData = { Trigger: [makeTaskData([{}])], Fetch: [makeTaskData([{ id: 9 }])] };
		const { runData, result, mockExecutionPersistence } = await runStepOn(
			chainWorkflow,
			'Send',
			{ reuseExecutionId: 'exec-past' },
			{ execution: makeExecution({ status: 'success', runData: priorRunData }) },
		);

		expect(mockExecutionPersistence.findSingleExecution).toHaveBeenCalledWith('exec-past', {
			includeData: true,
			unflattenData: true,
		});
		expect(runData.runData).toEqual(priorRunData);
		// Without this the engine walks past a target that already has run data.
		expect(runData.dirtyNodeNames).toEqual(['Send']);
		expect(result.inputMode).toBe('reused-execution');
		expect(result.reusedFromExecutionId).toBe('exec-past');
	});

	it('refuses an execution that belongs to another workflow', async () => {
		const harness = createRunAdapterForTests(chainWorkflow, {
			execution: { ...makeExecution({ status: 'success' }), workflowId: 'wf-other' },
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await expect(runStep('wf-1', 'Send', { reuseExecutionId: 'exec-past' })).rejects.toThrow(
			'belongs to a different workflow',
		);
		expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
	});

	it('rejects a node that is not in the workflow', async () => {
		const harness = createRunAdapterForTests(chainWorkflow);
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await expect(runStep('wf-1', 'Nope', undefined)).rejects.toThrow('has no node named "Nope"');
		expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
	});

	it('refuses a step the user cannot run through their own access, before it starts', async () => {
		const harness = createRunAdapterForTests(chainWorkflow, { threadId: 'thread-1' });
		const checker = mock<CredentialsPermissionChecker>();
		checker.checkForUser.mockRejectedValue(
			new UserError('Node "Send" uses the credential "Bot", which you cannot use'),
		);
		vi.mocked(Container.get).mockImplementation(((token: unknown) =>
			token === CredentialsPermissionChecker
				? checker
				: harness.getFromContainer(token)) as typeof Container.get);
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await expect(runStep('wf-1', 'Send', undefined)).resolves.toMatchObject({
			executionId: '',
			status: 'error',
			error: 'Node "Send" uses the credential "Bot", which you cannot use',
		});
		expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
		expect(harness.mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			expect.objectContaining({ status: 'error' }),
		);
	});

	it('rejects a disabled node instead of starting a run the engine would refuse', async () => {
		const workflow = {
			...chainWorkflow,
			nodes: chainWorkflow.nodes.map((node) =>
				node.name === 'Send' ? { ...node, disabled: true } : node,
			),
		};
		const harness = createRunAdapterForTests(workflow);
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await expect(runStep('wf-1', 'Send', undefined)).rejects.toThrow('is disabled');
	});

	it('names the trigger when the target is one, so a sibling trigger is not auto-detected', async () => {
		const { runData } = await runStepOn(chainWorkflow, 'Trigger');

		expect(runData.triggerToStartFrom).toEqual({ name: 'Trigger' });
		expect(runData.destinationNode).toEqual({ nodeName: 'Trigger', mode: 'inclusive' });
	});

	it('leaves the trigger unset for a normal node', async () => {
		const { runData } = await runStepOn(chainWorkflow, 'Send');

		expect(runData.triggerToStartFrom).toBeUndefined();
	});

	it('runs a past version graph when asked, without changing the workflow it belongs to', async () => {
		const harness = createRunAdapterForTests(chainWorkflow);
		harness.mockWorkflowHistoryService.getVersion.mockResolvedValue({
			versionId: 'v-old',
			nodes: [
				{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0] },
				{ name: 'Send', type: 'n8n-nodes-base.slack', typeVersion: 1, position: [1, 0] },
			],
			connections: { Trigger: { main: [[{ node: 'Send', type: 'main', index: 0 }]] } },
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await runStep('wf-1', 'Send', { versionId: 'v-old' });

		const runData = harness.mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.workflowData.id).toBe('wf-1');
		expect(runData.workflowData.nodes.map((node: { name: string }) => node.name)).toEqual([
			'Trigger',
			'Send',
		]);
	});

	it('runs a past version on the engine that the version stores, and records that version', async () => {
		const harness = createRunAdapterForTests({
			...chainWorkflow,
			versionId: 'v-draft',
			settings: { engineType: 'v1', timezone: 'Europe/Berlin' },
		});
		harness.mockWorkflowHistoryService.getVersion.mockResolvedValue({
			versionId: 'v-old',
			nodes: chainWorkflow.nodes,
			connections: chainWorkflow.connections,
			settings: { engineType: 'v2' },
		});
		const versionedSettings = mock<WorkflowVersionedSettingsService>();
		versionedSettings.forVersionRun.mockImplementation((settings, version) => ({
			...settings,
			...version.settings,
		}));
		vi.mocked(Container.get).mockImplementation(((token: unknown) =>
			token === WorkflowVersionedSettingsService
				? versionedSettings
				: harness.getFromContainer(token)) as typeof Container.get);
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await runStep('wf-1', 'Send', { versionId: 'v-old' });

		const runData = harness.mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.workflowData.versionId).toBe('v-old');
		expect(runData.workflowData.settings).toMatchObject({
			engineType: 'v2',
			timezone: 'Europe/Berlin',
		});
	});

	it('runs the draft on the draft engine when no version is named', async () => {
		const harness = createRunAdapterForTests({
			...chainWorkflow,
			versionId: 'v-draft',
			settings: { engineType: 'v1' },
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await runStep('wf-1', 'Send', undefined);

		const runData = harness.mockWorkflowRunner.run.mock.calls[0][0];
		expect(runData.workflowData.versionId).toBe('v-draft');
		expect(runData.workflowData.settings.engineType).toBe('v1');
	});

	it('reads the draft without touching history when no version is named', async () => {
		const harness = createRunAdapterForTests(chainWorkflow);
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await runStep('wf-1', 'Send', undefined);

		expect(harness.mockWorkflowHistoryService.getVersion).not.toHaveBeenCalled();
	});

	it('persists the partial-run shape the worker rebuilds from in queue mode', async () => {
		const { runData } = await runStepOn(
			chainWorkflow,
			'Send',
			{ mockInput: [{ json: { a: 1 } }] },
			{ queueMode: true },
		);

		// The worker takes the `runManually` branch only when `executionData`
		// carries no node execution stack, and reads these three fields.
		expect(runData.executionData.startData.destinationNode).toEqual({
			nodeName: 'Send',
			mode: 'inclusive',
		});
		expect(runData.executionData.resultData.runData.Fetch).toBeDefined();
		expect(runData.executionData.manualData.dirtyNodeNames).toEqual(['Send']);
		expect(runData.executionData.manualData.source).toBe('instance_ai');
	});

	it('grants the run read access to the files of the mock input only', async () => {
		const png = { id: 'filesystem-v2:a', data: 'filesystem-v2', mimeType: 'image/png' };
		const mockInput = [{ json: {}, binary: { data: png } }];

		const { runData } = await runStepOn(chainWorkflow, 'Send', { mockInput });
		const { runData: queued } = await runStepOn(
			chainWorkflow,
			'Send',
			{ mockInput },
			{ queueMode: true },
		);
		const { runData: withoutFiles } = await runStepOn(chainWorkflow, 'Send', {
			mockInput: [{ json: {} }],
		});

		// The workflow does not own the conversation files, so the node reads them through the grant.
		expect(runData.binaryDataAccess).toEqual([png.id]);
		expect(queued.executionData.binaryDataAccess).toEqual([png.id]);
		expect(withoutFiles.binaryDataAccess).toBeUndefined();
	});

	it('puts the mock input files where nodes look for them in combined binary mode', async () => {
		const png = { id: 'filesystem-v2:a', data: 'filesystem-v2', mimeType: 'image/png' };
		const other = { id: 'filesystem-v2:other', data: 'filesystem-v2', mimeType: 'image/png' };
		const combinedWorkflow = { ...chainWorkflow, settings: { binaryMode: 'combined' } };

		const { runData } = await runStepOn(combinedWorkflow, 'Send', {
			mockInput: [{ json: { _files: { forged: other } }, binary: { data: png } }],
		});

		expect(runData.runData.Fetch[0].data.main[0]).toEqual([
			{ json: { _files: { forged: other, data: png } } },
		]);
		// Only a file that the tool resolved gets a grant, not a binary that the model wrote into the JSON.
		expect(runData.binaryDataAccess).toEqual([png.id]);
	});

	it('leaves run data unset in queue mode for a chain run, so the worker runs the chain', async () => {
		const { runData } = await runStepOn(chainWorkflow, 'Send', undefined, { queueMode: true });

		// `createRunExecutionData` turns the explicit null into undefined, and
		// the worker's `runManually` routes a chain run on exactly that.
		expect(runData.executionData.resultData.runData).toBeUndefined();
		// No node execution stack, so `job-processor` rebuilds through
		// `runManually` instead of replaying a prepared stack.
		expect(runData.executionData.executionData).toBeUndefined();
	});

	it('leaves execution data unset outside queue mode, so the main runs the step', async () => {
		const { runData } = await runStepOn(chainWorkflow, 'Send', { mockInput: [{ json: { a: 1 } }] });

		expect(runData.executionData).toBeUndefined();
	});

	it("drops the target's pin so the step actually executes the node", async () => {
		const { runData, result } = await runStepOn(
			{ ...chainWorkflow, pinData: { Send: [{ json: { stale: true } }], Fetch: [{ json: {} }] } },
			'Send',
		);

		// A pinned node never executes, so leaving the pin on would make the step
		// replay stale output and report success.
		expect(runData.pinData).toEqual({ Fetch: [{ json: {} }] });
		expect(result.workflowPinnedNodeNames).toEqual(['Fetch']);
	});

	it('drops a pin that would beat the caller mock input', async () => {
		const { runData } = await runStepOn(
			{ ...chainWorkflow, pinData: { Fetch: [{ json: { pinned: true } }] } },
			'Send',
			{ mockInput: [{ json: { text: 'hi' } }] },
		);

		expect(runData.pinData).toEqual({});
		expect(runData.runData.Fetch[0].data.main[0]).toEqual([{ json: { text: 'hi' } }]);
	});

	it('does not report a mocked node as executed', async () => {
		const harness = createRunAdapterForTests(chainWorkflow, {
			execution: makeExecution({
				status: 'success',
				// The engine persists run data for the mocked nodes too, because
				// that is how it feeds the target. Only the target really ran.
				runData: {
					Trigger: [makeTaskData([{}])],
					Fetch: [makeTaskData([{}])],
					Send: [makeTaskData([{ ok: true }])],
				},
			}),
			allowSendingParameterValues: true,
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		const result = await runStep('wf-1', 'Send', { mockInput: [{ json: { a: 1 } }] });

		expect(result.mockedNodeNames.sort()).toEqual(['Fetch', 'Trigger']);
		expect(result.executedNodeNames).toEqual(['Send']);
	});

	it('keeps every executed node for a chain run', async () => {
		const harness = createRunAdapterForTests(chainWorkflow, {
			execution: makeExecution({
				status: 'success',
				runData: {
					Trigger: [makeTaskData([{}])],
					Fetch: [makeTaskData([{}])],
					Send: [makeTaskData([{ ok: true }])],
				},
			}),
			allowSendingParameterValues: true,
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		const result = await runStep('wf-1', 'Send', undefined);

		expect(result.executedNodeNames).toEqual(['Trigger', 'Fetch', 'Send']);
	});

	it('does not report a replayed node as executed', async () => {
		const priorRunData = {
			Trigger: [makeTaskData([{}])],
			Fetch: [makeTaskData([{ id: 9 }])],
			Send: [makeTaskData([{ old: true }])],
		};
		const harness = createRunAdapterForTests(chainWorkflow, {
			// The engine keeps the replayed entries in the final run data, so the
			// execution looks like the whole chain ran.
			execution: makeExecution({ status: 'success', runData: priorRunData }),
			allowSendingParameterValues: true,
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		const result = await runStep('wf-1', 'Send', { reuseExecutionId: 'exec-past' });

		// Only the target re-runs: `dirtyNodeNames` drops its stale data and the
		// run stops there.
		expect(result.executedNodeNames).toEqual(['Send']);
		expect(result.replayedNodeNames?.sort()).toEqual(['Fetch', 'Trigger']);
		expect(result.mockedNodeNames).toEqual([]);
	});

	it('omits a reused node the subgraph never carried', async () => {
		// Execution 97 covered the whole workflow, but a step on `Send` only pulls
		// in the nodes between the trigger and `Send`. `findSubgraph` drops the
		// rest, so they were offered for replay but never carried.
		const priorRunData = {
			Trigger: [makeTaskData([{}])],
			Fetch: [makeTaskData([{ id: 9 }])],
			Send: [makeTaskData([{ old: true }])],
			'Sibling Branch': [makeTaskData([{ unrelated: true }])],
		};
		const harness = createRunAdapterForTests(chainWorkflow, {
			execution: makeExecution({
				status: 'success',
				runData: {
					Trigger: [makeTaskData([{}])],
					Fetch: [makeTaskData([{ id: 9 }])],
					Send: [makeTaskData([{ ok: true }])],
				},
			}),
			allowSendingParameterValues: true,
		});
		harness.mockExecutionPersistence.findSingleExecution.mockResolvedValueOnce({
			...makeExecution({ status: 'success', runData: priorRunData }),
		} as never);
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		const result = await runStep('wf-1', 'Send', { reuseExecutionId: 'exec-past' });

		expect(result.replayedNodeNames?.sort()).toEqual(['Fetch', 'Trigger']);
		expect(result.executedNodeNames).toEqual(['Send']);
	});

	it('omits the replayed list for a chain run', async () => {
		const { result } = await runStepOn(chainWorkflow, 'Send');

		expect(result).not.toHaveProperty('replayedNodeNames');
	});

	it('reports the step in telemetry', async () => {
		const { mockTelemetry } = await runStepOn(
			chainWorkflow,
			'Send',
			{ mockInput: [{ json: { a: 1 } }] },
			{
				threadId: 'thread-1',
			},
		);

		expect(mockTelemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
			{
				user_id: 'user-1',
				thread_id: 'thread-1',
				workflow_id: 'wf-1',
				executed_by: 'ai',
				pinned_node_count: 0,
				exec_type: 'step',
				run_kind: 'step',
				input_mode: 'mocked',
				status: 'success',
			},
		);
	});

	it('refuses mocked input that would restart a loop above the target', async () => {
		// Trigger -> Loop; Loop "loop" -> Body -> Loop, and Body -> Send. The mock
		// leaves the done output empty, so the engine would restart the loop.
		const loopWorkflow = {
			id: 'wf-1',
			versionId: 'v-current',
			nodes: [
				{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0] },
				{ name: 'Loop', type: 'n8n-nodes-base.splitInBatches', typeVersion: 3, position: [1, 0] },
				{ name: 'Body', type: 'n8n-nodes-base.httpRequest', typeVersion: 1, position: [2, 0] },
				{ name: 'Send', type: 'n8n-nodes-base.noOp', typeVersion: 1, position: [3, 0] },
			],
			connections: {
				Trigger: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
				Loop: { main: [[], [{ node: 'Body', type: 'main', index: 0 }]] },
				Body: {
					main: [
						[
							{ node: 'Loop', type: 'main', index: 0 },
							{ node: 'Send', type: 'main', index: 0 },
						],
					],
				},
			},
		};
		const harness = createRunAdapterForTests(loopWorkflow, {
			execution: makeExecution({ status: 'success' }),
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await expect(runStep('wf-1', 'Send', { mockInput: [{ json: {} }] })).rejects.toThrow(
			'the mock leaves a Loop Over Items node unfinished, and n8n would restart it and execute these nodes for real (Loop)',
		);
		expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
	});

	it('refuses to run the chain when the reused execution covers nothing above the target', async () => {
		const harness = createRunAdapterForTests(chainWorkflow, {
			// The execution never reached the nodes above `Send`.
			execution: makeExecution({
				status: 'success',
				runData: { 'Sibling Branch': [makeTaskData([{}])] },
			}),
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		// Falling back to a chain run would call `Fetch` for real, which is the
		// opposite of what asking for replayed input means.
		await expect(runStep('wf-1', 'Send', { reuseExecutionId: 'exec-past' })).rejects.toThrow(
			'does not cover every node above "Send"',
		);
		expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
	});

	it('refuses to run the chain when the reused execution covers only part of the path', async () => {
		const harness = createRunAdapterForTests(chainWorkflow, {
			// The execution reached the trigger but stopped before `Fetch`, so a
			// replay would run `Fetch` for real.
			execution: makeExecution({
				status: 'success',
				runData: { Trigger: [makeTaskData([{}])] },
			}),
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await expect(runStep('wf-1', 'Send', { reuseExecutionId: 'exec-past' })).rejects.toThrow(
			'(Fetch)',
		);
		expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
	});

	describe('a tool attached to an Agent', () => {
		// Trigger -> Create Ticket -> Agent, with a Calculator tool on the Agent.
		const agentWorkflow = {
			id: 'wf-1',
			versionId: 'v-current',
			nodes: [
				{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0] },
				{
					name: 'Create Ticket',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					position: [1, 0],
				},
				{
					name: 'Agent',
					type: '@n8n/n8n-nodes-langchain.agent',
					typeVersion: 1,
					position: [2, 0],
				},
				{
					name: 'Calculator',
					type: '@n8n/n8n-nodes-langchain.toolCalculator',
					typeVersion: 1,
					position: [2, 1],
				},
			],
			connections: {
				Trigger: { main: [[{ node: 'Create Ticket', type: 'main', index: 0 }]] },
				'Create Ticket': { main: [[{ node: 'Agent', type: 'main', index: 0 }]] },
				Calculator: { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
			},
		};

		/** The same graph with a node that holds several tools in place of the tool. */
		const toolkitWorkflow = {
			...agentWorkflow,
			nodes: agentWorkflow.nodes.map((node) =>
				node.name === 'Calculator'
					? {
							...node,
							name: 'MCP Client',
							type: '@n8n/n8n-nodes-langchain.mcpClientTool',
							parameters: {},
						}
					: node,
			),
			connections: {
				Trigger: agentWorkflow.connections.Trigger,
				'Create Ticket': agentWorkflow.connections['Create Ticket'],
				'MCP Client': { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
			},
		};

		it('mocks the path above the Agent instead of running it', async () => {
			const { runData, result } = await runStepOn(agentWorkflow, 'Calculator', {
				mockInput: [{ json: { text: 'hello' } }],
			});

			// The tool has no main input of its own, so the nodes to keep from
			// running are the Agent's. Without this the plan degraded to a chain run
			// and "Create Ticket" wrote again.
			expect(runData.runData['Create Ticket'][0].data.main[0]).toEqual([
				{ json: { text: 'hello' } },
			]);
			expect(runData.runData.Trigger[0].data.main[0]).toEqual([{ json: {} }]);
			expect(runData.runData.Agent).toBeUndefined();
			expect(runData.dirtyNodeNames).toEqual(['Calculator']);
			expect(result.inputMode).toBe('mocked');
			expect(result.ranThroughNodeNames).toEqual(['Agent']);
		});

		it('replays the path above the Agent instead of running it', async () => {
			const priorRunData = {
				Trigger: [makeTaskData([{}])],
				'Create Ticket': [makeTaskData([{ id: 9 }])],
				Agent: [makeTaskData([{ answer: 'old' }])],
			};
			const { runData, result } = await runStepOn(
				agentWorkflow,
				'Calculator',
				{ reuseExecutionId: 'exec-past' },
				{ execution: makeExecution({ status: 'success', runData: priorRunData }) },
			);

			expect(runData.runData).toEqual(priorRunData);
			expect(runData.dirtyNodeNames).toEqual(['Calculator']);
			expect(result.inputMode).toBe('reused-execution');
			expect(result.ranThroughNodeNames).toEqual(['Agent']);
		});

		it('refuses to replay an execution where a node above the Agent failed', async () => {
			// The engine retries a failed node instead of reusing it, so "Create
			// Ticket" would send its request again.
			const harness = createRunAdapterForTests(agentWorkflow, {
				execution: makeExecution({
					status: 'error',
					runData: {
						Trigger: [makeTaskData([{}])],
						'Create Ticket': [makeTaskData([], { error: new Error('timed out') })],
					},
				}),
			});
			const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

			await expect(
				runStep('wf-1', 'Calculator', { reuseExecutionId: 'exec-past' }),
			).rejects.toThrow('so the run would execute them for real (Create Ticket)');
			expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		it('omits the root node list for a node that is its own root', async () => {
			const { result } = await runStepOn(agentWorkflow, 'Agent', {
				mockInput: [{ json: { a: 1 } }],
			});

			expect(result).not.toHaveProperty('ranThroughNodeNames');
		});

		it('passes the tool its arguments through the agent request', async () => {
			const { runData } = await runStepOn(agentWorkflow, 'Calculator', {
				mockInput: [{ json: {} }],
				toolArguments: { input: '2 + 2' },
			});

			// `rewireGraph` copies this onto the virtual Tool Executor, which runs the
			// only connected tool when the request names none, and looks the arguments
			// up by the tool's runtime name.
			expect(runData.agentRequest).toEqual({
				query: { Calculator: { input: '2 + 2' } },
				tool: { name: '' },
			});
		});

		it('sends an empty argument set for a tool that declares none', async () => {
			const { runData } = await runStepOn(agentWorkflow, 'Calculator', {
				mockInput: [{ json: {} }],
			});

			expect(runData.agentRequest).toEqual({
				query: { Calculator: {} },
				tool: { name: '' },
			});
		});

		it('refuses a tool that takes its arguments from the agent when none are given', async () => {
			const withFromAi = {
				...agentWorkflow,
				nodes: agentWorkflow.nodes.map((node) =>
					node.name === 'Calculator'
						? {
								...node,
								name: 'Create Ticket Tool',
								type: 'n8n-nodes-base.httpRequestTool',
								parameters: { url: "={{ $fromAI('url') }}", body: "={{ $fromAI('title') }}" },
							}
						: node,
				),
				connections: {
					Trigger: agentWorkflow.connections.Trigger,
					'Create Ticket': agentWorkflow.connections['Create Ticket'],
					'Create Ticket Tool': { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
				},
			};
			const harness = createRunAdapterForTests(withFromAi, {
				execution: makeExecution({ status: 'success' }),
			});
			const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

			// Running it with empty arguments fails for a reason that has nothing to
			// do with the user's problem, and the model would report that failure.
			await expect(
				runStep('wf-1', 'Create Ticket Tool', { mockInput: [{ json: {} }] }),
			).rejects.toThrow('Pass toolArguments with: url, title');
			expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		it('refuses a node that holds several tools', async () => {
			// The Tool Executor matches a member by a name built from the node name
			// and the server's tool name (`buildMcpToolName`), so nothing here can
			// name one. A miss reports success with no result and no error.
			const harness = createRunAdapterForTests(toolkitWorkflow, {
				execution: makeExecution({ status: 'success' }),
			});
			const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

			await expect(runStep('wf-1', 'MCP Client', { mockInput: [{ json: {} }] })).rejects.toThrow(
				'holds several tools, and a step run cannot pick one of them',
			);
			expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		describe('a tool shared by two Agents', () => {
			const agentNode = (name: string, x: number) => ({
				name,
				type: '@n8n/n8n-nodes-langchain.agent',
				typeVersion: 1,
				position: [x, 0],
			});
			const sharedToolWorkflow = (main: Record<string, unknown>) => ({
				id: 'wf-1',
				versionId: 'v-current',
				nodes: [
					{
						name: 'Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
					},
					agentNode('Agent A', 1),
					{ name: 'POST', type: 'n8n-nodes-base.httpRequest', typeVersion: 1, position: [2, 0] },
					agentNode('Agent B', 3),
					{
						name: 'Calculator',
						type: '@n8n/n8n-nodes-langchain.toolCalculator',
						typeVersion: 1,
						position: [2, 1],
					},
				],
				connections: {
					...main,
					Calculator: {
						ai_tool: [
							[
								{ node: 'Agent B', type: 'ai_tool', index: 0 },
								{ node: 'Agent A', type: 'ai_tool', index: 0 },
							],
						],
					},
				},
			});

			it('refuses the run when one Agent runs above the other', async () => {
				// Trigger -> Agent A -> POST -> Agent B. The engine can pick Agent B,
				// and then Agent A and "POST" run for real.
				const harness = createRunAdapterForTests(
					sharedToolWorkflow({
						Trigger: { main: [[{ node: 'Agent A', type: 'main', index: 0 }]] },
						'Agent A': { main: [[{ node: 'POST', type: 'main', index: 0 }]] },
						POST: { main: [[{ node: 'Agent B', type: 'main', index: 0 }]] },
					}),
					{ execution: makeExecution({ status: 'success' }) },
				);
				const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

				await expect(runStep('wf-1', 'Calculator', { mockInput: [{ json: {} }] })).rejects.toThrow(
					'"Agent A" runs above another of them, so a step run would run "Agent A" and the nodes after it again',
				);
				expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
			});

			it('runs the tool when the Agents sit on parallel branches', async () => {
				const { result } = await runStepOn(
					sharedToolWorkflow({
						Trigger: {
							main: [
								[
									{ node: 'Agent A', type: 'main', index: 0 },
									{ node: 'POST', type: 'main', index: 0 },
								],
							],
						},
						POST: { main: [[{ node: 'Agent B', type: 'main', index: 0 }]] },
					}),
					'Calculator',
					{ mockInput: [{ json: {} }] },
				);

				expect(result.inputMode).toBe('mocked');
				expect(result.ranThroughNodeNames?.sort()).toEqual(['Agent A', 'Agent B']);
			});
		});

		// The engine records a tool's run under `ai_tool`, and the node that
		// carries the run — `PartialExecutionToolExecutor` — is not in the
		// workflow. Reported as-is, the result hid the tool and named a node the
		// user cannot open.
		describe('the result of a tool step run', () => {
			/** An execution shaped the way the engine leaves a tool step run. */
			const toolRunExecution = () =>
				makeExecution({
					status: 'success',
					lastNodeExecuted: TOOL_EXECUTOR_NODE_NAME,
					runData: {
						Trigger: [makeTaskData([{ ok: true }])],
						// The tool keeps its items, under the connection that carried them.
						Calculator: [
							{
								startTime: 1,
								executionTime: 1,
								executionIndex: 2,
								executionStatus: 'success',
								source: [],
								data: { ai_tool: [[{ json: { response: 4 } }]] },
							} as unknown as ITaskData,
						],
						// The executor re-serializes the same result as one string.
						[TOOL_EXECUTOR_NODE_NAME]: [makeTaskData([{ json: '4' } as unknown as IDataObject])],
					},
				});

			it("reports the tool's own output under the tool's name", async () => {
				const { result } = await runStepOn(
					agentWorkflow,
					'Calculator',
					{ mockInput: [{ json: {} }] },
					{ execution: toolRunExecution(), allowSendingParameterValues: true },
				);

				expect(result.data).toHaveProperty('Calculator');
				expect(String(result.data?.Calculator)).toContain('"response": 4');
			});

			it('never names the virtual node the workflow does not contain', async () => {
				const { result } = await runStepOn(
					agentWorkflow,
					'Calculator',
					{ mockInput: [{ json: {} }] },
					{ execution: toolRunExecution(), allowSendingParameterValues: true },
				);

				expect(result.data).not.toHaveProperty(TOOL_EXECUTOR_NODE_NAME);
				expect(result.executedNodeNames).not.toContain(TOOL_EXECUTOR_NODE_NAME);
				expect(result.lastNodeExecuted).toBe('Calculator');
			});

			it('reports an error on the virtual node against the tool', async () => {
				const failed = makeExecution({
					status: 'error',
					lastNodeExecuted: TOOL_EXECUTOR_NODE_NAME,
					workflowNodes: agentWorkflow.nodes as WorkflowNode[],
					runData: {
						[TOOL_EXECUTOR_NODE_NAME]: [
							{
								startTime: 1,
								executionTime: 1,
								executionIndex: 1,
								executionStatus: 'error',
								source: [],
								error: { message: 'tool blew up' },
							} as unknown as ITaskData,
						],
					},
				});
				const { result } = await runStepOn(
					agentWorkflow,
					'Calculator',
					{ mockInput: [{ json: {} }] },
					{ execution: failed },
				);

				expect(result.nodeErrors?.map((nodeError) => nodeError.nodeName)).toEqual(['Calculator']);
			});

			it('leaves a run on a node in the main graph alone', async () => {
				const { result } = await runStepOn(chainWorkflow, 'Send', undefined, {
					allowSendingParameterValues: true,
					execution: makeExecution({
						status: 'success',
						lastNodeExecuted: 'Send',
						runData: { Send: [makeTaskData([{ sent: true }])] },
					}),
				});

				expect(result.lastNodeExecuted).toBe('Send');
				expect(result.data).toHaveProperty('Send');
			});
		});

		// A tool whose output goes nowhere has no node to run it. The plan reads
		// as a chain run, which the engine would start and then kill with an error
		// about a graph the caller never asked about.
		describe('a tool nothing runs', () => {
			/** The same graph with the tool's connection to the Agent removed. */
			const orphanToolWorkflow = {
				...agentWorkflow,
				connections: {
					Trigger: agentWorkflow.connections.Trigger,
					'Create Ticket': agentWorkflow.connections['Create Ticket'],
				},
			};

			it('refuses the run instead of starting one that cannot work', async () => {
				const harness = createRunAdapterForTests(orphanToolWorkflow, {
					execution: makeExecution({ status: 'success' }),
				});
				const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

				await expect(runStep('wf-1', 'Calculator', { mockInput: [{ json: {} }] })).rejects.toThrow(
					'no node is connected to run it',
				);
				expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
			});

			it('does not claim the tool runs in the main graph', async () => {
				const harness = createRunAdapterForTests(orphanToolWorkflow, {
					execution: makeExecution({ status: 'success' }),
				});
				const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

				// The old message said `toolArguments` applies only to a tool node and
				// that this one runs in the main graph. Both are wrong about a tool.
				const failure = await runStep('wf-1', 'Calculator', {
					toolArguments: { input: '2 + 2' },
				}).catch((error: Error) => error);

				expect(failure).toBeInstanceOf(Error);
				expect((failure as Error).message).not.toContain('runs in the main graph');
				expect((failure as Error).message).toContain('connect it to an Agent');
			});
		});

		it('refuses a node the MCP registry added, whose type carries the server slug', async () => {
			// The registry saves a server as `@n8n/mcp-registry.<slug>` and routes
			// every one of them to one hidden runtime class, so the type on the
			// canvas is never that class's name. Matching the class alone let this
			// node through, and the Tool Executor then matched no member and
			// reported success with no result.
			const registryWorkflow = {
				...toolkitWorkflow,
				nodes: toolkitWorkflow.nodes.map((node) =>
					node.name === 'MCP Client'
						? { ...node, name: 'Linear', type: '@n8n/mcp-registry.linear' }
						: node,
				),
				connections: {
					Trigger: agentWorkflow.connections.Trigger,
					'Create Ticket': agentWorkflow.connections['Create Ticket'],
					Linear: { ai_tool: [[{ node: 'Agent', type: 'ai_tool', index: 0 }]] },
				},
			};
			const harness = createRunAdapterForTests(registryWorkflow, {
				execution: makeExecution({ status: 'success' }),
			});
			const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

			await expect(runStep('wf-1', 'Linear', { mockInput: [{ json: {} }] })).rejects.toThrow(
				'holds several tools, and a step run cannot pick one of them',
			);
			expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		it('refuses a sub-node that is not a tool', async () => {
			const withModel = {
				...agentWorkflow,
				nodes: [
					...agentWorkflow.nodes,
					{
						name: 'OpenAI Chat Model',
						type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						typeVersion: 1,
						position: [3, 1],
					},
				],
				connections: {
					...agentWorkflow.connections,
					'OpenAI Chat Model': {
						ai_languageModel: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]],
					},
				},
			};
			const harness = createRunAdapterForTests(withModel, {
				execution: makeExecution({ status: 'success' }),
			});
			const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

			// The engine has no Tool Executor path for a model, so the run would fail
			// with "connect a trigger" and teach the model nothing.
			await expect(runStep('wf-1', 'OpenAI Chat Model', undefined)).rejects.toThrow(
				'cannot run on its own — n8n runs it as part of "Agent"',
			);

			expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		it('carries the agent request to a worker in queue mode', async () => {
			const { runData } = await runStepOn(
				agentWorkflow,
				'Calculator',
				{ mockInput: [{ json: {} }], toolArguments: { input: '2 + 2' } },
				{ queueMode: true },
			);

			// The transient top-level fields do not survive the hand-off, so the
			// worker rebuilds the run from `execution.data`.
			expect(runData.executionData.manualData.agentRequest).toEqual({
				query: { Calculator: { input: '2 + 2' } },
				tool: { name: '' },
			});
		});
	});

	it('refuses tool arguments for a node in the main graph', async () => {
		const harness = createRunAdapterForTests(chainWorkflow, {
			execution: makeExecution({ status: 'success' }),
		});
		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;

		await expect(runStep('wf-1', 'Send', { toolArguments: { a: 1 } })).rejects.toThrow(
			'applies only to a tool node',
		);
		expect(harness.mockWorkflowRunner.run).not.toHaveBeenCalled();
	});
});

describe('createExecutionAdapter on engine v2', () => {
	const V2_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';
	const V2_PAST_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb';

	const v2Workflow = {
		id: 'wf-1',
		versionId: 'v-current',
		settings: { engineType: 'v2' },
		nodes: [
			{ name: 'Trigger', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0] },
			{ name: 'Fetch', type: 'n8n-nodes-base.httpRequest', typeVersion: 1, position: [1, 0] },
			{ name: 'Send', type: 'n8n-nodes-base.slack', typeVersion: 1, position: [2, 0] },
		],
		connections: {
			Trigger: { main: [[{ node: 'Fetch', type: 'main', index: 0 }]] },
			Fetch: { main: [[{ node: 'Send', type: 'main', index: 0 }]] },
		},
	};

	const pausedOutcome: EngineV2RunOutcome = { kind: 'paused' };

	beforeEach(() => {
		vi.clearAllMocks();
	});

	/** `statuses` are what the data plane reports on each status read, the last one repeating. */
	function createV2Harness(options?: {
		statuses?: string[];
		execution?: ReturnType<typeof makeExecution>;
		readable?: boolean;
		outcome?: EngineV2RunOutcome;
		threadId?: string;
		pushRef?: string;
	}) {
		const harness = createRunAdapterForTests(v2Workflow, {
			execution: makeExecution({ status: 'success' }),
			threadId: options?.threadId,
			pushRef: options?.pushRef,
		});
		harness.mockWorkflowRunner.run.mockResolvedValue(V2_ID);

		const statuses = [...(options?.statuses ?? ['success'])];
		const nextStatus = () => (statuses.length > 1 ? statuses.shift() : statuses[0]);
		const reader = mock<EngineV2ExecutionReader>();
		reader.findOne.mockImplementation((async (
			id: string,
			access: unknown,
			readOptions?: { includeData?: boolean },
		) => {
			// The viewer reads check access with a function, the status reads with a list.
			if (options?.readable === false && typeof access === 'function') return undefined;
			if (readOptions?.includeData === false) {
				return { id, workflowId: 'wf-1', status: nextStatus() };
			}
			return { ...(options?.execution ?? makeExecution({ status: 'success' })), id };
		}) as never);

		const dataPlane = mock<EngineDataPlaneProxyService>();
		dataPlane.isAvailable.mockReturnValue(true);
		dataPlane.cancelExecution.mockResolvedValue({ cancelled: true, finishedAt: new Date() });
		const executionList = mock<ExecutionListService>();
		harness.engineV2Dispatcher.routesToEngineV2.mockReturnValue(true);
		const engineV2Runs = mock<EngineV2RunAwaiter>();
		engineV2Runs.runAndWait.mockImplementation(async (runData, { onStarted }) => {
			await harness.mockWorkflowRunner.run(runData);
			onStarted?.(V2_ID as ExecutionIdV2);
			return {
				executionId: V2_ID as ExecutionIdV2,
				outcome: options?.outcome ?? { kind: 'finished', status: 'success' },
			};
		});

		vi.mocked(Container.get).mockImplementation(((token: unknown) => {
			if (token === EngineV2ExecutionReader) return reader;
			if (token === EngineDataPlaneProxyService) return dataPlane;
			if (token === ExecutionListService) return executionList;
			if (token === EngineV2RunAwaiter) return engineV2Runs;
			return harness.getFromContainer(token);
		}) as typeof Container.get);

		const runStep = harness.adapter.runStep as NonNullable<typeof harness.adapter.runStep>;
		return { ...harness, runStep, reader, dataPlane, executionList, engineV2Runs };
	}

	describe('run()', () => {
		it('runs in manual mode and names the trigger, so the engine keeps the pin data', async () => {
			const { adapter, mockWorkflowRunner } = createV2Harness();

			await adapter.run('wf-1', { body: { name: 'Ada' } });

			const runData = mockWorkflowRunner.run.mock.calls[0][0];
			expect(runData.executionMode).toBe('manual');
			expect(runData.triggerToStartFrom).toEqual({ name: 'Trigger' });
			expect(runData.startNodes).toBeUndefined();
			expect(runData.executionData).toBeUndefined();
			expect(runData.pinData.Trigger).toBeDefined();
		});

		it('records the run in the audit log with the engine v2 execution id before the run ends', async () => {
			const { adapter, engineV2Runs, mockEventService } = createV2Harness();
			const auditEvent = [
				'workflow-executed',
				expect.objectContaining({
					user: expect.objectContaining({ id: 'user-1' }),
					workflowId: 'wf-1',
					executionId: V2_ID,
					source: 'assistant',
				}),
			] as const;
			engineV2Runs.runAndWait.mockImplementation(async (_runData, { onStarted }) => {
				onStarted?.(V2_ID as ExecutionIdV2);
				// The start callback must record the run before it returns, so a fast run cannot end first.
				expect(mockEventService.emit).toHaveBeenCalledWith(...auditEvent);
				return {
					executionId: V2_ID as ExecutionIdV2,
					outcome: { kind: 'finished', status: 'success' },
				};
			});

			await adapter.run('wf-1');

			const auditCalls = mockEventService.emit.mock.calls.filter(
				([name]) => name === 'workflow-executed',
			);
			expect(auditCalls).toHaveLength(1);
		});

		it('links the engine v2 execution to the active tool call span', async () => {
			const { adapter } = createV2Harness();

			const span = await runInToolCallSpan(async () => await adapter.run('wf-1'));

			expect(span.attributes).toMatchObject({
				'n8n.execution.id': V2_ID,
				'n8n.workflow.id': 'wf-1',
			});
			expect(span.events.map(({ name }) => name)).toEqual(['workflow execution started']);
		});

		it('waits for the end of the run without polling, and reads the result from the data plane', async () => {
			const { adapter, reader, engineV2Runs, mockActiveExecutions, mockExecutionPersistence } =
				createV2Harness({
					execution: makeExecution({
						status: 'success',
						runData: { Trigger: [makeTaskData([{}])], Fetch: [makeTaskData([{ id: 1 }])] },
					}),
				});

			const result = await adapter.run('wf-1', undefined, {
				timeout: 300,
				verificationPinData: { Fetch: [{ id: 1 }] },
			});

			expect(result).toMatchObject({ executionId: V2_ID, status: 'success' });
			expect(engineV2Runs.runAndWait).toHaveBeenCalledWith(expect.anything(), {
				timeoutMs: 300,
				abortSignal: undefined,
				onStarted: expect.any(Function),
			});
			expect(reader.findOne).toHaveBeenCalledTimes(1);
			expect(reader.findOne).toHaveBeenCalledWith(V2_ID, expect.any(Function));
			expect(mockActiveExecutions.has).not.toHaveBeenCalled();
			// No control-plane row exists, so no verification pins are pruned from one.
			expect(mockExecutionPersistence.findSingleExecution).not.toHaveBeenCalled();
			expect(mockExecutionPersistence.updateExistingExecution).not.toHaveBeenCalled();
		});

		it('reads the result of a run that pauses, and does not stop the run', async () => {
			const { adapter, dataPlane, reader } = createV2Harness({
				outcome: pausedOutcome,
				execution: makeExecution({ status: 'waiting' }),
			});

			const result = await adapter.run('wf-1', undefined, { timeout: 300 });

			expect(result).toMatchObject({ executionId: V2_ID, status: 'waiting' });
			expect(reader.findOne).not.toHaveBeenCalledWith(V2_ID, ['wf-1'], { includeData: false });
			expect(dataPlane.cancelExecution).not.toHaveBeenCalled();
		});

		it.each(['error', 'canceled'] as const)(
			'reads the result of a run that ends with the %s status, and does not stop the run',
			async (status) => {
				const { adapter, dataPlane } = createV2Harness({
					outcome: { kind: 'finished', status },
					execution: makeExecution({ status, error: { message: 'Node "Fetch" failed' } }),
				});

				const result = await adapter.run('wf-1', undefined, { timeout: 300 });

				expect(result).toMatchObject({
					executionId: V2_ID,
					error: expect.stringContaining('Node "Fetch" failed'),
				});
				expect(dataPlane.cancelExecution).not.toHaveBeenCalled();
			},
		);

		it.each(['success', 'waiting'])(
			'reads the result of a run whose status is %s when the time runs out',
			async (status) => {
				const { adapter, dataPlane, reader } = createV2Harness({
					outcome: { kind: 'timeout' },
					statuses: [status],
				});

				const result = await adapter.run('wf-1', undefined, { timeout: 300 });

				expect(result).toMatchObject({ executionId: V2_ID, status: 'success' });
				expect(reader.findOne).toHaveBeenCalledWith(V2_ID, ['wf-1'], { includeData: false });
				expect(dataPlane.cancelExecution).not.toHaveBeenCalled();
			},
		);

		it.each(['new', 'running'])(
			'stops the run on the data plane when the time runs out and its status is %s',
			async (status) => {
				const { adapter, dataPlane } = createV2Harness({
					outcome: { kind: 'timeout' },
					statuses: [status],
				});

				const result = await adapter.run('wf-1', undefined, { timeout: 300 });

				expect(result).toMatchObject({
					executionId: V2_ID,
					status: 'error',
					error: 'Execution timed out after 300ms and was cancelled',
				});
				expect(dataPlane.cancelExecution).toHaveBeenCalledWith(V2_ID);
			},
		);

		it.each([
			[
				'fails',
				(reader: ReturnType<typeof createV2Harness>['reader']) =>
					reader.findOne.mockRejectedValueOnce(new Error('data plane down')),
			],
			[
				'finds no execution',
				(reader: ReturnType<typeof createV2Harness>['reader']) =>
					reader.findOne.mockResolvedValueOnce(undefined),
			],
		])(
			'stops the run when the time runs out and the status read %s',
			async (_name, breakStatusRead) => {
				const { adapter, dataPlane, reader } = createV2Harness({ outcome: { kind: 'timeout' } });
				breakStatusRead(reader);

				const result = await adapter.run('wf-1', undefined, { timeout: 300 });

				expect(result).toMatchObject({
					status: 'error',
					error: expect.stringContaining('timed out'),
				});
				expect(dataPlane.cancelExecution).toHaveBeenCalledWith(V2_ID);
			},
		);

		it('stops the run after the status read limit when the time runs out and the read does not answer', async () => {
			vi.useFakeTimers();
			onTestFinished(() => {
				vi.useRealTimers();
			});
			const { adapter, dataPlane, reader } = createV2Harness({ outcome: { kind: 'timeout' } });
			reader.findOne.mockReturnValueOnce(new Promise(() => {}) as never);

			const result = adapter.run('wf-1', undefined, { timeout: 300 });
			await vi.advanceTimersByTimeAsync(ENGINE_V2_CALL_TIMEOUT_MS - 1);
			expect(dataPlane.cancelExecution).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);

			await expect(result).resolves.toMatchObject({
				status: 'error',
				error: expect.stringContaining('timed out'),
			});
			expect(dataPlane.cancelExecution).toHaveBeenCalledWith(V2_ID);
		});

		it('stops the run on the data plane when the caller aborts', async () => {
			const { adapter, dataPlane, engineV2Runs } = createV2Harness({
				outcome: { kind: 'aborted' },
			});
			const controller = new AbortController();
			controller.abort();

			const result = await adapter.run('wf-1', undefined, { abortSignal: controller.signal });

			expect(result).toMatchObject({
				status: 'error',
				error: 'Execution was cancelled',
				cancelled: true,
			});
			expect(engineV2Runs.runAndWait).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ abortSignal: controller.signal }),
			);
			expect(dataPlane.cancelExecution).toHaveBeenCalledWith(V2_ID);
		});

		it('reports the cancellation after the call limit when the stop does not answer', async () => {
			vi.useFakeTimers();
			onTestFinished(() => {
				vi.useRealTimers();
			});
			const { adapter, dataPlane } = createV2Harness({ outcome: { kind: 'aborted' } });
			dataPlane.cancelExecution.mockReturnValue(new Promise(() => {}));

			let settled = false;
			const result = adapter
				.run('wf-1', undefined, { abortSignal: AbortSignal.abort() })
				.finally(() => (settled = true));
			await vi.advanceTimersByTimeAsync(ENGINE_V2_CALL_TIMEOUT_MS - 1);
			expect(settled).toBe(false);
			await vi.advanceTimersByTimeAsync(1);

			await expect(result).resolves.toMatchObject({
				status: 'error',
				error: 'Execution was cancelled',
			});
		});

		it('reports the cancellation when the stop fails', async () => {
			const { adapter, dataPlane } = createV2Harness({ outcome: { kind: 'aborted' } });
			dataPlane.cancelExecution.mockRejectedValue(new Error('already finished'));

			const result = await adapter.run('wf-1', undefined, {
				abortSignal: AbortSignal.abort(),
			});

			expect(result).toMatchObject({ status: 'error', error: 'Execution was cancelled' });
		});

		it('passes the default 5-minute timeout and the push ref to the engine v2 wait', async () => {
			const { adapter, engineV2Runs } = createV2Harness({ pushRef: 'push-1' });

			await adapter.run('wf-1', undefined);

			expect(engineV2Runs.runAndWait).toHaveBeenCalledWith(
				expect.objectContaining({ pushRef: 'push-1' }),
				{ timeoutMs: 300_000, abortSignal: undefined, onStarted: expect.any(Function) },
			);
		});

		it('tracks the failed run and passes on the error when the engine v2 wait cannot start', async () => {
			const { adapter, dataPlane, engineV2Runs, mockEventService, mockTelemetry } = createV2Harness(
				{
					threadId: 'thread-1',
				},
			);
			const failure = new OperationalError('Engine v2 could not subscribe to the lifecycle events');
			engineV2Runs.runAndWait.mockRejectedValue(failure);

			await expect(adapter.run('wf-1', undefined)).rejects.toBe(failure);
			expect(mockEventService.emit).not.toHaveBeenCalledWith(
				'workflow-executed',
				expect.anything(),
			);
			expect(mockTelemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
				expect.objectContaining({ workflow_id: 'wf-1', status: 'error' }),
			);
			expect(dataPlane.cancelExecution).not.toHaveBeenCalled();
		});

		it('waits for a run that does not go to engine v2 as for any v1 run', async () => {
			const {
				adapter,
				engineV2Runs,
				engineV2Dispatcher,
				mockWorkflowRunner,
				mockActiveExecutions,
			} = createV2Harness();
			engineV2Dispatcher.routesToEngineV2.mockReturnValue(false);
			mockWorkflowRunner.run.mockResolvedValue('exec-1');

			const result = await adapter.run('wf-1', undefined);

			expect(result).toMatchObject({ executionId: 'exec-1' });
			expect(mockActiveExecutions.has).toHaveBeenCalledWith('exec-1');
			expect(engineV2Runs.runAndWait).not.toHaveBeenCalled();
			expect(Container.get).not.toHaveBeenCalledWith(EngineV2RunAwaiter);
		});
	});

	describe('runStep()', () => {
		it('waits for the end of a step run without polling', async () => {
			const { runStep, reader, engineV2Runs, mockActiveExecutions } = createV2Harness();

			const result = await runStep('wf-1', 'Send', { mockInput: [{ json: { text: 'hello' } }] });

			expect(result).toMatchObject({ executionId: V2_ID, status: 'success', inputMode: 'mocked' });
			expect(engineV2Runs.runAndWait).toHaveBeenCalledTimes(1);
			expect(reader.findOne).not.toHaveBeenCalledWith(V2_ID, ['wf-1'], { includeData: false });
			expect(mockActiveExecutions.has).not.toHaveBeenCalled();
		});

		it('reports a step run that pauses as waiting, and does not stop the run', async () => {
			const { runStep, dataPlane } = createV2Harness({
				outcome: pausedOutcome,
				execution: makeExecution({ status: 'waiting' }),
			});

			const result = await runStep('wf-1', 'Send', { mockInput: [{ json: { text: 'hello' } }] });

			expect(result).toMatchObject({ executionId: V2_ID, status: 'waiting' });
			expect(dataPlane.cancelExecution).not.toHaveBeenCalled();
		});

		it('stops a step run that still runs when the time runs out', async () => {
			const { runStep, dataPlane, reader } = createV2Harness({
				outcome: { kind: 'timeout' },
				statuses: ['running'],
			});

			const result = await runStep('wf-1', 'Send', {
				mockInput: [{ json: { text: 'hello' } }],
				timeout: 300,
			});

			expect(result).toMatchObject({
				status: 'error',
				error: 'Execution timed out after 300ms and was cancelled',
				cancelled: true,
			});
			expect(reader.findOne).toHaveBeenCalledWith(V2_ID, ['wf-1'], { includeData: false });
			expect(dataPlane.cancelExecution).toHaveBeenCalledWith(V2_ID);
		});

		it('stops a step run on the data plane when the caller aborts', async () => {
			const { runStep, dataPlane, engineV2Runs } = createV2Harness({
				outcome: { kind: 'aborted' },
			});
			const controller = new AbortController();
			controller.abort();

			const result = await runStep('wf-1', 'Send', {
				mockInput: [{ json: { text: 'hello' } }],
				abortSignal: controller.signal,
			});

			expect(result).toMatchObject({
				status: 'error',
				error: 'Execution was cancelled',
				cancelled: true,
			});
			expect(engineV2Runs.runAndWait).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ abortSignal: controller.signal }),
			);
			expect(dataPlane.cancelExecution).toHaveBeenCalledWith(V2_ID);
		});

		it('tracks the failed step run and passes on the error when the engine v2 wait cannot start', async () => {
			const { runStep, engineV2Runs, mockTelemetry } = createV2Harness({ threadId: 'thread-1' });
			const failure = new OperationalError('Engine v2 could not subscribe to the lifecycle events');
			engineV2Runs.runAndWait.mockRejectedValue(failure);

			await expect(
				runStep('wf-1', 'Send', { mockInput: [{ json: { text: 'hello' } }] }),
			).rejects.toBe(failure);
			expect(mockTelemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.BUILDER_EXECUTED_WORKFLOW,
				{
					user_id: 'user-1',
					thread_id: 'thread-1',
					workflow_id: 'wf-1',
					executed_by: 'ai',
					pinned_node_count: 0,
					exec_type: 'step',
					run_kind: 'step',
					input_mode: 'mocked',
					status: 'error',
				},
			);
		});

		it('replays the run data of a past engine v2 execution', async () => {
			const priorRunData = { Trigger: [makeTaskData([{}])], Fetch: [makeTaskData([{ id: 9 }])] };
			const { runStep, mockWorkflowRunner, mockExecutionPersistence } = createV2Harness({
				execution: makeExecution({ status: 'success', runData: priorRunData }),
			});

			const result = await runStep('wf-1', 'Send', { reuseExecutionId: V2_PAST_ID });

			const runData = mockWorkflowRunner.run.mock.calls[0][0];
			expect(runData.runData).toEqual(priorRunData);
			expect(result.reusedFromExecutionId).toBe(V2_PAST_ID);
			expect(mockExecutionPersistence.findSingleExecution).not.toHaveBeenCalled();
		});

		it('refuses a past engine v2 execution the user cannot read', async () => {
			const { runStep, mockWorkflowRunner } = createV2Harness({ readable: false });

			await expect(runStep('wf-1', 'Send', { reuseExecutionId: V2_PAST_ID })).rejects.toThrow(
				`Execution ${V2_PAST_ID} not found`,
			);
			expect(mockWorkflowRunner.run).not.toHaveBeenCalled();
		});

		it('passes on the engine error for a step run that the engine cannot do', async () => {
			const { runStep, mockWorkflowRunner } = createV2Harness();
			mockWorkflowRunner.run.mockRejectedValue(
				new NotImplementedError('Engine v2 cannot run a workflow as an AI tool yet.'),
			);

			await expect(runStep('wf-1', 'Send', undefined)).rejects.toThrow(
				'Engine v2 cannot run a workflow as an AI tool yet.',
			);
		});
	});

	describe('execution actions', () => {
		it('reports a running execution as running', async () => {
			const { adapter, mockActiveExecutions } = createV2Harness({ statuses: ['running'] });

			await expect(adapter.getStatus(V2_ID)).resolves.toEqual({
				executionId: V2_ID,
				status: 'running',
			});
			expect(mockActiveExecutions.has).not.toHaveBeenCalled();
		});

		it('reports the outcome of a settled execution', async () => {
			const { adapter } = createV2Harness({ statuses: ['success'] });

			await expect(adapter.getStatus(V2_ID)).resolves.toMatchObject({
				executionId: V2_ID,
				status: 'success',
			});
		});

		it('hides an execution the user cannot read', async () => {
			const { adapter } = createV2Harness({ readable: false });

			await expect(adapter.getStatus(V2_ID)).rejects.toThrow(`Execution ${V2_ID} not found`);
			await expect(adapter.getResult(V2_ID)).rejects.toThrow(`Execution ${V2_ID} not found`);
			await expect(adapter.stop(V2_ID)).rejects.toThrow(`Execution ${V2_ID} not found`);
		});

		it('waits for the result of a running execution', async () => {
			const { adapter, reader } = createV2Harness({ statuses: ['running', 'running', 'success'] });

			await expect(adapter.getResult(V2_ID)).resolves.toMatchObject({ status: 'success' });
			expect(reader.findOne).toHaveBeenCalledWith(V2_ID, ['wf-1'], { includeData: false });
		});

		it('stops a running execution on the data plane', async () => {
			const { adapter, dataPlane, reader } = createV2Harness({ statuses: ['running'] });

			await expect(adapter.stop(V2_ID)).resolves.toEqual({
				success: true,
				message: `Execution ${V2_ID} cancelled`,
			});
			expect(dataPlane.cancelExecution).toHaveBeenCalledWith(V2_ID);
			expect(reader.findOne).toHaveBeenCalledWith(V2_ID, expect.any(Function), {
				includeData: false,
			});
		});

		it('does not stop an execution that already settled', async () => {
			const { adapter, dataPlane } = createV2Harness({ statuses: ['success'] });

			await expect(adapter.stop(V2_ID)).resolves.toEqual({
				success: false,
				message: `Execution ${V2_ID} is not currently running`,
			});
			expect(dataPlane.cancelExecution).not.toHaveBeenCalled();
		});

		it('reports no stop when the run ends before the engine can cancel it', async () => {
			const { adapter, dataPlane } = createV2Harness({ statuses: ['running'] });
			dataPlane.cancelExecution.mockResolvedValue({ cancelled: false, status: 'completed' });

			await expect(adapter.stop(V2_ID)).resolves.toMatchObject({ success: false });
		});

		it('lists the executions of both engines when the engine-v2 module is on', async () => {
			const { adapter, mockExecutionRepository } = createExecutionAdapterForTests();
			const dataPlane = mock<EngineDataPlaneProxyService>();
			dataPlane.isAvailable.mockReturnValue(true);
			const executionList = mock<ExecutionListService>();
			const containerGet = vi
				.spyOn(Container, 'get')
				.mockImplementation(((token: unknown) =>
					token === EngineDataPlaneProxyService
						? dataPlane
						: executionList) as typeof Container.get);
			onTestFinished(() => containerGet.mockRestore());
			executionList.findPageWithCount.mockResolvedValue({
				results: [
					{
						id: V2_ID,
						workflowId: 'wf-1',
						workflowName: 'My workflow',
						status: 'success',
						mode: 'manual',
						finished: true,
						createdAt: new Date('2026-01-01T00:00:00Z'),
						startedAt: new Date('2026-01-01T00:00:00Z'),
						stoppedAt: new Date('2026-01-01T00:01:00Z'),
					},
					{
						id: 'exec-running',
						workflowId: 'wf-1',
						status: 'running',
						mode: 'manual',
						createdAt: new Date('2026-01-01T00:00:00Z'),
						startedAt: new Date('2026-01-01T00:00:00Z'),
						stoppedAt: null as never,
					},
				],
				nextCursor: null,
				count: 2,
				estimated: false,
			});

			const executions = await adapter.list({ workflowId: 'wf-1', limit: 5 });

			expect(executionList.findPageWithCount).toHaveBeenCalledWith(
				expect.objectContaining({ workflowId: 'wf-1', range: { limit: 5 } }),
			);
			expect(executions).toEqual([
				expect.objectContaining({
					id: V2_ID,
					workflowName: 'My workflow',
					status: 'success',
					startedAt: '2026-01-01T00:00:00.000Z',
					finishedAt: '2026-01-01T00:01:00.000Z',
				}),
				expect.objectContaining({ id: 'exec-running', finishedAt: undefined }),
			]);
			expect(mockExecutionRepository.findManyByRangeQuery).not.toHaveBeenCalled();
		});
	});
});

describe('getGatewayConfigOrNull', () => {
	async function callGet(adapter: InstanceAiAdapterService) {
		return await (
			adapter as unknown as {
				getGatewayConfigOrNull: () => Promise<unknown>;
			}
		).getGatewayConfigOrNull();
	}

	it('returns the config when the gateway service resolves', async () => {
		const config = {
			nodes: ['openAi', 'anthropic'],
			credentialTypes: ['openAiApi', 'anthropicApi'],
			providerConfig: {},
		};
		const adapter = createAdapterWithGatewayMock(vi.fn().mockResolvedValue(config));

		await expect(callGet(adapter)).resolves.toEqual(config);
	});

	it('returns null when the gateway service throws (unlicensed / 404 / network)', async () => {
		const adapter = createAdapterWithGatewayMock(
			vi.fn().mockRejectedValue(new Error('AI Gateway is not licensed')),
		);

		await expect(callGet(adapter)).resolves.toBeNull();
	});

	it('returns null without calling the service when n8n Connect is disabled', async () => {
		const getGatewayConfig = vi.fn().mockResolvedValue({
			nodes: ['openAi'],
			credentialTypes: ['openAiApi'],
			providerConfig: {},
		});
		const adapter = createAdapterWithGatewayMock(getGatewayConfig, { enabled: false });

		await expect(callGet(adapter)).resolves.toBeNull();
		expect(getGatewayConfig).not.toHaveBeenCalled();
	});
});

describe('createCredentialAdapter — getAiGatewayNodeRejection', () => {
	const geminiType = '@n8n/n8n-nodes-langchain.googleGemini';

	async function getRejection(parameters: NodeJSON['parameters'], options?: { enabled?: boolean }) {
		const adapter = createAdapterWithGatewayMock(
			vi.fn().mockResolvedValue({
				nodes: [geminiType],
				credentialTypes: ['googlePalmApi'],
				providerConfig: {},
				supportedActions: { [geminiType]: { text: ['message'] } },
			}),
			{ enabled: options?.enabled },
		);
		const description = {
			properties: [
				{ displayName: 'Resource', name: 'resource', type: 'options', default: 'text' },
				{ displayName: 'Operation', name: 'operation', type: 'options', default: 'message' },
			],
		};
		(adapter as unknown as { nodeTypes: Pick<NodeTypesProxy, 'getByNameAndVersion'> }).nodeTypes = {
			getByNameAndVersion: vi.fn(
				() => ({ description }) as unknown as ReturnType<NodeTypesProxy['getByNameAndVersion']>,
			),
		};
		const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;
		return await adapter.createContext(mockUser).credentialService.getAiGatewayNodeRejection!(
			{ type: geminiType, typeVersion: 1, parameters },
			'googlePalmApi',
		);
	}

	it.each([
		[{}, undefined],
		[{ resource: 'image' }, 'image.message not supported'],
	])('judges %j by the action it runs with node defaults', async (parameters, expected) => {
		await expect(getRejection(parameters)).resolves.toBe(expected);
	});

	it('returns nothing when Gateway credits are off', async () => {
		await expect(getRejection({ resource: 'image' }, { enabled: false })).resolves.toBeUndefined();
	});
});

describe('trackGatewayAvailability', () => {
	async function callTrack(adapter: InstanceAiAdapterService) {
		await (
			adapter as unknown as {
				trackGatewayAvailability: () => Promise<void>;
			}
		).trackGatewayAvailability();
	}

	it('emits instance_ai_gateway_available with node and credential-type counts on success', async () => {
		const track = vi.fn();
		const adapter = createAdapterWithGatewayMock(
			vi.fn().mockResolvedValue({
				nodes: ['openAi', 'anthropic'],
				credentialTypes: ['openAiApi', 'anthropicApi'],
				providerConfig: {},
			}),
			{ telemetry: { track } },
		);

		await callTrack(adapter);

		expect(track).toHaveBeenCalledWith('instance_ai_gateway_available', {
			nodeCount: 2,
			credentialTypeCount: 2,
		});
	});

	it('does not emit gateway_available when the fetch fails', async () => {
		const track = vi.fn();
		const adapter = createAdapterWithGatewayMock(
			vi.fn().mockRejectedValue(new Error('unlicensed')),
			{ telemetry: { track } },
		);

		await callTrack(adapter);

		expect(track).not.toHaveBeenCalled();
	});
});

describe('createNodeAdapter — n8n Connect annotations', () => {
	type GatewayConfigLike = {
		nodes: string[];
		credentialTypes: string[];
		providerConfig: Record<string, unknown>;
		supportedActions?: Record<string, Record<string, string[]>>;
		minNodeTypeVersion?: Record<string, number>;
		hiddenNodeProperties?: Record<string, string[]>;
	};

	function createNodeServiceWithGateway(
		nodes: Array<Record<string, unknown>>,
		gatewayConfig: GatewayConfigLike | null,
	) {
		const getGatewayConfig = vi.fn(async () => {
			if (gatewayConfig === null) throw new Error('AI Gateway is not licensed');
			return gatewayConfig;
		});

		const adapter = createAdapterWithGatewayMock(getGatewayConfig);

		(
			adapter as unknown as {
				nodesCache: {
					promise: Promise<Array<Record<string, unknown>>>;
					expiresAt: number;
				};
			}
		).nodesCache = {
			promise: Promise.resolve(nodes),
			expiresAt: Date.now() + 60_000,
		};

		const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;
		return {
			adapter,
			getGatewayConfig,
			makeContext: () => adapter.createContext(mockUser),
		};
	}

	const openAiNode = {
		name: 'openAi',
		displayName: 'OpenAI',
		description: 'Chat with OpenAI models',
		version: [1, 2],
		properties: [],
		inputs: ['main'],
		outputs: ['main'],
	} satisfies Record<string, unknown>;

	const cohereNode = {
		name: 'cohere',
		displayName: 'Cohere',
		description: 'Chat with Cohere',
		version: 1,
		properties: [],
		inputs: ['main'],
		outputs: ['main'],
	} satisfies Record<string, unknown>;

	it('attaches the gateway meta to a node listed in config.nodes on listSearchable', async () => {
		const { makeContext } = createNodeServiceWithGateway([openAiNode, cohereNode], {
			nodes: ['openAi'],
			credentialTypes: ['openAiApi'],
			providerConfig: {},
			supportedActions: { openAi: { chat: ['message'] } },
			minNodeTypeVersion: { openAi: 2 },
			hiddenNodeProperties: { openAi: ['baseURL'] },
		});

		const results = await makeContext().nodeService.listSearchable();
		const openAiResult = results.find((n) => n.name === 'openAi');

		expect(openAiResult).toBeDefined();
		expect((openAiResult as { aiGateway?: unknown }).aiGateway).toEqual({
			supported: true,
			operations: { chat: ['message'] },
			minVersion: 2,
			hiddenProperties: ['baseURL'],
		});
	});

	it('omits the gateway meta for nodes not in config.nodes', async () => {
		const { makeContext } = createNodeServiceWithGateway([openAiNode, cohereNode], {
			nodes: ['openAi'],
			credentialTypes: ['openAiApi'],
			providerConfig: {},
		});

		const results = await makeContext().nodeService.listSearchable();
		const cohereResult = results.find((n) => n.name === 'cohere');

		expect(cohereResult).toBeDefined();
		expect((cohereResult as { aiGateway?: unknown }).aiGateway).toBeUndefined();
	});

	it('emits no gateway meta on any node when the gateway config is unavailable', async () => {
		const { makeContext } = createNodeServiceWithGateway([openAiNode, cohereNode], null);

		const results = await makeContext().nodeService.listSearchable();

		for (const r of results) {
			expect((r as { aiGateway?: unknown }).aiGateway).toBeUndefined();
		}
	});

	it('attaches the gateway meta on getDescription for a supported node', async () => {
		const { makeContext } = createNodeServiceWithGateway([openAiNode], {
			nodes: ['openAi'],
			credentialTypes: ['openAiApi'],
			providerConfig: {},
			supportedActions: { openAi: { chat: ['message'] } },
			minNodeTypeVersion: { openAi: 2 },
		});

		const desc = await makeContext().nodeService.getDescription('openAi');

		expect((desc as { aiGateway?: unknown }).aiGateway).toEqual({
			supported: true,
			operations: { chat: ['message'] },
			minVersion: 2,
		});
	});

	it('reads a node description without fetching Gateway metadata when requested', async () => {
		const { makeContext, getGatewayConfig } = createNodeServiceWithGateway([openAiNode], {
			nodes: ['openAi'],
			credentialTypes: ['openAiApi'],
			providerConfig: {},
		});

		const nodeService = makeContext().nodeService;
		// Exclude the adapter's initial Gateway availability check.
		getGatewayConfig.mockClear();
		const description = await nodeService.getDescription('openAi', undefined, {
			includeGatewayMetadata: false,
		});

		expect(description.name).toBe('openAi');
		expect(description.properties).toEqual(openAiNode.properties);
		expect(description.aiGateway).toBeUndefined();
		expect(getGatewayConfig).not.toHaveBeenCalled();
	});

	it('preserves the __operation_only__ marker for nodes without a resource dimension', async () => {
		const pdfCoNode = {
			name: 'pdfCo',
			displayName: 'PDF.co',
			description: 'PDF operations',
			version: 1,
			properties: [],
			inputs: ['main'],
			outputs: ['main'],
		} satisfies Record<string, unknown>;

		const { makeContext } = createNodeServiceWithGateway([pdfCoNode], {
			nodes: ['pdfCo'],
			credentialTypes: ['pdfCoApi'],
			providerConfig: {},
			supportedActions: { pdfCo: { __operation_only__: ['pdfToText', 'ocr'] } },
		});

		const results = await makeContext().nodeService.listSearchable();
		expect((results[0] as { aiGateway?: unknown }).aiGateway).toEqual({
			supported: true,
			operations: { __operation_only__: ['pdfToText', 'ocr'] },
		});
	});
});

describe('resolveExperimentGates', () => {
	const user = { id: 'user-1', createdAt: new Date() } as unknown as User;
	const getFeatureFlagForInstance = vi.fn();

	function stubContainer(
		flags: Record<string, string | boolean>,
		{ customMcpServers = false }: { customMcpServers?: boolean } = {},
	) {
		const getFeatureFlags = vi.fn().mockResolvedValue(flags);
		getFeatureFlagForInstance.mockReset();
		// One stub for every token: the PostHog client, the module registry, and the flag gate.
		vi.spyOn(Container, 'get').mockImplementation((token: unknown) =>
			token === SkillSyncGate
				? { isEnabled: false }
				: {
						getFeatureFlags,
						getFeatureFlagForInstance,
						isActive: () => true,
						isEnabled: vi.fn().mockResolvedValue(customMcpServers),
					},
		);
		return getFeatureFlags;
	}

	function createAdapter(): InstanceAiAdapterService {
		return createAdapterWithGatewayMock(vi.fn());
	}

	const allEnabled = {
		[CONFIG_EVALUATIONS_FLAG]: CONFIG_EVALUATIONS_ENABLED_VARIANT,
		[INSTANCE_AI_CONVERSATION_HISTORY_FLAG]: INSTANCE_AI_CONVERSATION_HISTORY_ENABLED_VARIANT,
		[INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG]: INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_ENABLED_VARIANT,
		[INSTANCE_AI_SETUP_PANEL_FLAG]: INSTANCE_AI_SETUP_PANEL_ENABLED_VARIANT,
		[INSTANCE_AI_NODE_USAGE_FLAG]: true,
		[NODE_VERSION_PICKER_FLAG]: true,
	};

	it('resolves per-user gates with one user flag fetch', async () => {
		const getFeatureFlags = stubContainer(allEnabled);

		await expect(createAdapter().resolveExperimentGates(user)).resolves.toEqual({
			configEvalsEnabled: true,
			conversationHistoryEnabled: true,
			draftWorkflowPreviewEnabled: true,
			setupPanelEnabled: true,
			setupPanelVariant: 'variant',
			nodeUsageEnabled: true,
			folderExplorationEnabled: true,
			nodeVersionChangesEnabled: true,
			instanceContextEnabled: true,
			assistantSkillsEnabled: true,
			customMcpServersEnabled: false,
		});
		expect(getFeatureFlags).toHaveBeenCalledTimes(1);
		expect(getFeatureFlags).toHaveBeenCalledWith(user);
		expect(getFeatureFlagForInstance).not.toHaveBeenCalled();
	});

	it.each([true, false])('reads skill sources %s from the Skill Sync gate', async (enabled) => {
		const flags = { [INSTANCE_AI_NODE_USAGE_FLAG]: true };
		const getFeatureFlags = vi.fn().mockResolvedValue(flags);
		getFeatureFlagForInstance.mockReset().mockResolvedValue(false);
		vi.spyOn(Container, 'get').mockImplementation((token: unknown) =>
			token === SkillSyncGate
				? { isEnabled: enabled }
				: { getFeatureFlags, getFeatureFlagForInstance },
		);

		const gates = await createAdapter().resolveExperimentGates(user);

		expect(gates.skillSourcesEnabled).toBe(enabled ? true : undefined);
		expect(getFeatureFlags).toHaveBeenCalledTimes(1);
	});

	it.each([true, false])('reads workflows in skills %s from its flag gate', async (enabled) => {
		const getFeatureFlags = vi.fn().mockResolvedValue({});
		getFeatureFlagForInstance.mockReset().mockResolvedValue(false);
		const isEnabled = vi.fn().mockResolvedValue(enabled);
		vi.spyOn(Container, 'get').mockImplementation((token: unknown) =>
			token === WorkflowsInSkillsFlagGate
				? { isEnabled }
				: { getFeatureFlags, getFeatureFlagForInstance, isEnabled: false },
		);

		const gates = await createAdapter().resolveExperimentGates(user);

		expect(gates.workflowsInSkillsEnabled).toBe(enabled ? true : undefined);
	});

	it('keeps the shipped surfaces on when user flag evaluation fails', async () => {
		const getFeatureFlags = stubContainer(allEnabled);
		getFeatureFlags.mockRejectedValue(new Error('PostHog failed'));

		await expect(createAdapter().resolveExperimentGates(user)).resolves.toMatchObject({
			instanceContextEnabled: true,
			nodeUsageEnabled: false,
			folderExplorationEnabled: true,
			assistantSkillsEnabled: true,
		});
	});

	it.each(['control', 'variant'])('passes the preferences note variant %s', async (variant) => {
		stubContainer({ [INSTANCE_AI_EMPTY_PREFERENCES_NOTE_FLAG]: variant });

		await expect(createAdapter().resolveExperimentGates(user)).resolves.toMatchObject({
			preferencesNoteVariant: variant,
		});
	});

	it.each(['variant', 'control', undefined])('gates Gateway actions for %s', async (variant) => {
		stubContainer(variant ? { '171_gateway_credits_adoption_nudges': variant } : {});
		const gates = await createAdapter().resolveExperimentGates(user);
		expect(gates.gatewayActionsEnabled).toBe(variant === 'variant' ? true : undefined);
	});

	// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	it.each([
		['variant', true],
		['control', undefined],
		[undefined, undefined],
	])('enables the unpublished workflows reminder hand-off for %s: %s', async (variant, enabled) => {
		stubContainer(variant ? { [UNPUBLISHED_WORKFLOWS_REMINDER_FLAG]: variant } : {});

		const gates = await createAdapter().resolveExperimentGates(user);
		expect(gates.unpublishedWorkflowsReminderEnabled).toBe(enabled);
	});
	// EOF Experiment cleanup

	it('disables experiment gates for control variants', async () => {
		stubContainer({
			[CONFIG_EVALUATIONS_FLAG]: 'control',
			[INSTANCE_AI_CONVERSATION_HISTORY_FLAG]: 'control',
			[INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_FLAG]: 'control',
			[INSTANCE_AI_SETUP_PANEL_FLAG]: 'control',
			[INSTANCE_AI_NODE_USAGE_FLAG]: false,
		});

		await expect(createAdapter().resolveExperimentGates(user)).resolves.toEqual({
			configEvalsEnabled: false,
			conversationHistoryEnabled: false,
			draftWorkflowPreviewEnabled: false,
			setupPanelEnabled: false,
			setupPanelVariant: 'control',
			nodeUsageEnabled: false,
			folderExplorationEnabled: true,
			instanceContextEnabled: true,
			assistantSkillsEnabled: true,
			customMcpServersEnabled: false,
		});
	});

	it.each([true, 'unexpected'])(
		'keeps setup disabled for invalid assignment %s',
		async (assignment) => {
			stubContainer({ [INSTANCE_AI_SETUP_PANEL_FLAG]: assignment });

			const gates = await createAdapter().resolveExperimentGates(user);

			expect(gates.setupPanelEnabled).toBe(false);
			expect(gates).not.toHaveProperty('setupPanelVariant');
		},
	);

	it.each([
		[true, true],
		[false, false],
	])(
		'reads the custom MCP servers gate for the instance, as the server routes do (%s)',
		async (instanceOn, enabled) => {
			stubContainer(allEnabled, { customMcpServers: instanceOn });

			await expect(createAdapter().resolveExperimentGates(user)).resolves.toMatchObject({
				customMcpServersEnabled: enabled,
			});
		},
	);

	it('closes the instance context gate while the activity log is off', async () => {
		stubContainer(allEnabled);

		const adapter = createAdapterWithGatewayMock(vi.fn(), { activityLogEnabled: false });

		await expect(adapter.resolveExperimentGates(user)).resolves.toMatchObject({
			instanceContextEnabled: false,
		});
	});

	it('opens the node version changes gate only on a boolean true', async () => {
		stubContainer({ ...allEnabled, [NODE_VERSION_PICKER_FLAG]: 'variant' });

		await expect(createAdapter().resolveExperimentGates(user)).resolves.not.toHaveProperty(
			'nodeVersionChangesEnabled',
		);
	});

	it('fails experiment gates closed when no flags resolve', async () => {
		stubContainer({});

		await expect(createAdapter().resolveExperimentGates(user)).resolves.toEqual({
			configEvalsEnabled: false,
			conversationHistoryEnabled: false,
			draftWorkflowPreviewEnabled: false,
			setupPanelEnabled: false,
			nodeUsageEnabled: false,
			folderExplorationEnabled: true,
			instanceContextEnabled: true,
			assistantSkillsEnabled: true,
			customMcpServersEnabled: false,
		});
	});

	it('fails experiment gates closed if flag resolution rejects unexpectedly', async () => {
		const getFeatureFlags = stubContainer(allEnabled);
		getFeatureFlags.mockRejectedValueOnce(new Error('PostHog unreachable'));

		await expect(createAdapter().resolveExperimentGates(user)).resolves.toEqual({
			configEvalsEnabled: false,
			conversationHistoryEnabled: false,
			draftWorkflowPreviewEnabled: false,
			setupPanelEnabled: false,
			nodeUsageEnabled: false,
			folderExplorationEnabled: true,
			instanceContextEnabled: true,
			assistantSkillsEnabled: true,
			customMcpServersEnabled: false,
		});
	});
});

describe('MCP registry discovery', () => {
	const user = { id: 'user-1', createdAt: new Date() } as unknown as User;

	interface McpStubs {
		registrySearch?: Mock;
		registryGetBySlugs?: Mock;
		listConnectionsForUser?: Mock;
	}

	/** Route `Container.get` by token for services that the adapter resolves lazily. */
	function stubContainer(stubs: McpStubs = {}) {
		const search = stubs.registrySearch ?? vi.fn().mockResolvedValue([]);
		const getBySlugs = stubs.registryGetBySlugs ?? vi.fn().mockResolvedValue([]);
		const listConnectionsForUser = stubs.listConnectionsForUser ?? vi.fn().mockResolvedValue([]);

		vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
			if (token === McpRegistryService) return { search, getBySlugs };
			if (token === InstanceAiMcpRegistryService) return { listConnectionsForUser };
			if (token === ModuleRegistry) return { isActive: () => false };
			if (token === WorkflowEngineDefaults) return { getSetup: () => engineV1Setup };
			throw new Error(`Unexpected Container.get call in test: ${String(token)}`);
		});

		return { search, getBySlugs, listConnectionsForUser };
	}

	function createAdapter(): InstanceAiAdapterService {
		return createAdapterWithGatewayMock(vi.fn());
	}

	describe('mcpService', () => {
		const registryHit = {
			slug: 'google-drive',
			name: 'googleDrive',
			title: 'Google Drive',
			description: 'Work with Drive files',
			url: 'https://example.com/mcp',
			transport: 'streamableHttp',
			authentication: 'googleDriveMcpOAuth2Api',
			credentialType: 'googleDriveMcpOAuth2Api',
			tools: [{ name: 'list_files', title: 'List files' }],
			metadata: { nodeTypeName: '@n8n/mcp-registry.googleDrive' },
			isTemplated: false,
		};
		const templatedHit = {
			...registryHit,
			slug: 'databricks-genie',
			name: 'databricksGenie',
			title: 'Databricks Genie',
			url: '={{$self["host"]}}/api/2.0/mcp/genie',
			isTemplated: true,
		};
		const registryServer = {
			name: 'google-drive',
			slug: 'google-drive',
			title: 'Google Drive',
			description: 'Google Drive MCP server',
			tagline: 'Work with Drive files',
			version: '1.0.0',
			updatedAt: '2026-08-26T00:00:00.000Z',
			icons: [],
			authType: 'usesCredentials',
			usesCredentials: [
				{ credentialType: 'googleDriveOAuth2Api', name: 'OAuth2', value: 'oAuth2' },
			],
			remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp' }],
			tools: [{ name: 'list_files', title: 'List files' }],
			isOfficial: true,
			origin: 'registry',
			status: 'active',
		};
		const templatedRegistryServer = {
			...registryServer,
			name: 'databricks-genie',
			slug: 'databricks-genie',
			title: 'Databricks Genie',
			remotes: [
				{
					type: 'streamable-http-templated',
					url: '={{$self["host"]}}/api/2.0/mcp/genie',
				},
			],
		};

		it('is absent from the context when MCP connections are unavailable', () => {
			stubContainer();

			expect(createAdapter().createContext(user).mcpService).toBeUndefined();
		});

		it('strips host-only fields from registry hits', async () => {
			const { search } = stubContainer({
				registrySearch: vi.fn().mockResolvedValue([registryHit]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			const results = await context.mcpService!.search(['drive']);

			expect(search).toHaveBeenCalledWith(['drive']);
			// url/transport/authentication/metadata never reach the agent.
			expect(results).toEqual([
				{
					slug: 'google-drive',
					title: 'Google Drive',
					description: 'Work with Drive files',
					tools: ['list_files'],
				},
			]);
		});

		it('drops a server the user already has a connection for', async () => {
			stubContainer({
				registrySearch: vi
					.fn()
					.mockResolvedValue([registryHit, { ...registryHit, slug: 'notion', title: 'Notion' }]),
				listConnectionsForUser: vi.fn().mockResolvedValue([{ serverSlug: 'google-drive' }]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			const results = await context.mcpService!.search(['drive', 'notion']);

			expect(results.map((result) => result.slug)).toEqual(['notion']);
		});

		// This path cannot resolve a templated url, so `createConnection` refuses
		// such a row. Offering it would end at a credential picker and an error.
		it('drops a templated server from search results', async () => {
			stubContainer({
				registrySearch: vi.fn().mockResolvedValue([registryHit, templatedHit]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			const results = await context.mcpService!.search(['drive', 'genie']);

			expect(results.map((result) => result.slug)).toEqual(['google-drive']);
		});

		it('drops a templated server from an exact slug lookup', async () => {
			stubContainer({
				registryGetBySlugs: vi.fn().mockResolvedValue([templatedRegistryServer]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			expect(await context.mcpService!.getServers(['databricks-genie'])).toEqual([]);
		});

		it('drops a server without a usable connection from an exact slug lookup', async () => {
			stubContainer({
				registryGetBySlugs: vi.fn().mockResolvedValue([{ ...registryServer, remotes: [] }]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			expect(await context.mcpService!.getServers(['google-drive'])).toEqual([]);
		});

		it('resolves exact slugs with credential options for the connect card', async () => {
			const { getBySlugs } = stubContainer({
				registryGetBySlugs: vi.fn().mockResolvedValue([registryServer]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			const results = await context.mcpService!.getServers(['google-drive', 'made-up']);

			expect(getBySlugs).toHaveBeenCalledWith(['google-drive', 'made-up']);
			expect(results.map((result) => result.slug)).toEqual(['google-drive']);
			expect(results[0].usesCredentials).toEqual(registryServer.usesCredentials);
		});

		it('never offers Gateway credits in search results or slug lookups', async () => {
			stubContainer({
				registrySearch: vi.fn().mockResolvedValue([
					registryHit,
					{
						...registryHit,
						slug: 'n8n-connect-brave-search',
						authentication: 'none',
						credential: AI_GATEWAY_MANAGED_TAG,
					},
					{ ...registryHit, slug: 'no-auth-server', authentication: 'none' },
				]),
				registryGetBySlugs: vi
					.fn()
					.mockResolvedValue(
						pairAiGatewayServers(
							[firecrawlMockServer, firecrawlAiGatewayMockServer, braveSearchAiGatewayMockServer],
							() => true,
						),
					),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			const searchResults = await context.mcpService!.search(['drive', 'brave', 'no-auth']);
			const servers = await context.mcpService!.getServers(['firecrawl']);

			expect(searchResults.map((result) => result.slug)).toEqual([
				'google-drive',
				'no-auth-server',
			]);
			expect(servers.map(({ slug, usesCredentials }) => ({ slug, usesCredentials }))).toEqual([
				{
					slug: 'firecrawl',
					usesCredentials: [
						{ credentialType: 'firecrawlMcpOAuth2Api', name: 'OAuth2', value: 'oAuth2' },
					],
				},
			]);
		});

		it('lists slugs with a connection row, not just the loadable ones', async () => {
			stubContainer({
				listConnectionsForUser: vi
					.fn()
					.mockResolvedValue([{ serverSlug: 'google-drive' }, { serverSlug: 'retired' }]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			expect(await context.mcpService!.listConnections()).toEqual([
				{ slug: 'google-drive' },
				{ slug: 'retired' },
			]);
		});

		it('reports a slug once even with several connection rows for it', async () => {
			stubContainer({
				listConnectionsForUser: vi
					.fn()
					.mockResolvedValue([{ serverSlug: 'google-drive' }, { serverSlug: 'google-drive' }]),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			expect(await context.mcpService!.listConnections()).toEqual([{ slug: 'google-drive' }]);
		});

		it('surfaces a lookup failure rather than reporting no connections', async () => {
			stubContainer({
				listConnectionsForUser: vi.fn().mockRejectedValue(new Error('query failed')),
			});
			const context = createAdapter().createContext(user, { mcpConnectionsAvailable: true });

			await expect(context.mcpService!.listConnections()).rejects.toThrow('query failed');
		});
	});
});

describe('resolveMetricProviders', () => {
	const registry = new LlmJudgeProviderRegistry();
	const user = mock<User>();

	const baseInput = (metricOverrides: Record<string, unknown> = {}) => ({
		name: 'Eval',
		startNodeName: 'Chat',
		endNodeName: 'Agent',
		dataTableId: 'dt1',
		metrics: [
			{
				name: 'Helpfulness',
				preset: 'helpfulness' as const,
				credentialId: 'cred1',
				model: 'gpt-4o',
				outputType: 'numeric' as const,
				actualAnswer: '={{ $json.output }}',
				userQuery: '={{ $json.input }}',
				...metricOverrides,
			},
		],
	});

	it('derives the provider node type from the credential type', async () => {
		const credentialsFinderService = mock<CredentialsFinderService>();
		credentialsFinderService.findCredentialForUser.mockResolvedValue(
			mock<CredentialsEntity>({ type: 'openAiApi' }),
		);

		const result = await resolveMetricProviders(baseInput(), {
			user,
			credentialsFinderService,
			llmJudgeProviderRegistry: registry,
		});

		expect(result.metrics[0].provider).toBe('@n8n/n8n-nodes-langchain.lmChatOpenAi');
		expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith('cred1', user, [
			'credential:read',
		]);
	});

	it('leaves an explicitly supplied provider untouched (no credential lookup)', async () => {
		const credentialsFinderService = mock<CredentialsFinderService>();

		const result = await resolveMetricProviders(
			baseInput({ provider: '@n8n/n8n-nodes-langchain.lmChatAnthropic' }),
			{ user, credentialsFinderService, llmJudgeProviderRegistry: registry },
		);

		expect(result.metrics[0].provider).toBe('@n8n/n8n-nodes-langchain.lmChatAnthropic');
		expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
	});

	it('throws a UserError when the credential is not found or inaccessible', async () => {
		const credentialsFinderService = mock<CredentialsFinderService>();
		credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

		await expect(
			resolveMetricProviders(baseInput(), {
				user,
				credentialsFinderService,
				llmJudgeProviderRegistry: registry,
			}),
		).rejects.toThrow(UserError);
	});

	it('throws a UserError when the credential type is not a supported provider', async () => {
		const credentialsFinderService = mock<CredentialsFinderService>();
		credentialsFinderService.findCredentialForUser.mockResolvedValue(
			mock<CredentialsEntity>({ type: 'httpBasicAuth' }),
		);

		await expect(
			resolveMetricProviders(baseInput(), {
				user,
				credentialsFinderService,
				llmJudgeProviderRegistry: registry,
			}),
		).rejects.toThrow(UserError);
	});

	it('throws an UnexpectedError when the provider registry is unavailable', async () => {
		const credentialsFinderService = mock<CredentialsFinderService>();

		await expect(
			resolveMetricProviders(baseInput(), {
				user,
				credentialsFinderService,
				llmJudgeProviderRegistry: undefined,
			}),
		).rejects.toThrow(UnexpectedError);
	});
});

// ---------------------------------------------------------------------------
// createContext — builder delegate wiring
// ---------------------------------------------------------------------------

describe('createContext — builder delegate wiring', () => {
	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	afterEach(() => {
		// Container.get is globally spied below (multiple tokens routed through
		// one mockImplementation) — restore it so later tests keep the real,
		// module-inactive-by-default ModuleRegistry.
		vi.restoreAllMocks();
	});

	/** Route Container.get for the two tokens createContext resolves when wiring the builder delegate. */
	function mockBuilderModuleActive(delegate: InstanceAiBuilderDelegate) {
		const moduleRegistry = { isActive: vi.fn().mockReturnValue(true), settings: new Map() };
		const builderDelegateAdapter = { createDelegate: vi.fn().mockReturnValue(delegate) };
		const credentialProvider = mock<AgentCredentialProvider>();
		const builderService = {
			createCredentialProvider: vi.fn().mockReturnValue(credentialProvider),
		};
		vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
			if (token === ModuleRegistry) return moduleRegistry;
			if (token === InstanceAiBuilderDelegateAdapterService) return builderDelegateAdapter;
			if (token === AgentsBuilderService) return builderService;
			if (token === WorkflowEngineDefaults) return { getSetup: () => engineV1Setup };
			throw new Error(`Unexpected Container.get call in test: ${String(token)}`);
		});
		return { ...builderDelegateAdapter, builderService, credentialProvider };
	}

	it.each([
		{
			name: 'omits Agent builds when Settings > Agents is off',
			moduleActive: true,
			agentsEnabled: false,
			expected: false,
		},
		{
			name: 'wires Agent builds when the module is active and Settings > Agents is on',
			moduleActive: true,
			agentsEnabled: true,
			expected: true,
		},
		{
			name: 'omits Agent builds when the module is inactive',
			moduleActive: false,
			agentsEnabled: true,
			expected: false,
		},
		{
			name: 'omits Agent builds when the user lacks the per-project builder scopes',
			moduleActive: true,
			agentsEnabled: true,
			agentBuilderEnabled: false,
			expected: false,
		},
	])('$name', async ({ moduleActive, agentsEnabled, agentBuilderEnabled, expected }) => {
		const { createOrchestrationTools } = await import(
			'../../../../../@n8n/instance-ai/dist/tools/index.js'
		);
		const service = createAdapterWithGatewayMock(vi.fn());
		const delegate = mock<InstanceAiBuilderDelegate>();
		delegate.getBuilderTools.mockReturnValue([]);
		mockBuilderModuleActive(delegate);
		const moduleRegistry = Container.get(ModuleRegistry);
		vi.mocked(moduleRegistry.isActive).mockReturnValue(moduleActive);
		moduleRegistry.settings.set('agents', { enabled: agentsEnabled });

		const context = service.createContext(mockUser, {
			threadId: 'thread-1',
			projectId: 'proj-1',
			agentId: 'agent-42',
			...(agentBuilderEnabled === false ? { agentBuilderEnabled: false } : {}),
		});
		const orchestrationContext = mock<OrchestrationContext>();
		orchestrationContext.domainContext = context;
		const tools = createOrchestrationTools(orchestrationContext);

		expect(context.builderDelegate).toBe(expected ? delegate : undefined);
		expect(context.agentBuilderTarget).toEqual(
			expected ? { agentId: 'agent-42', projectId: 'proj-1' } : undefined,
		);
		expect(tools.has('agent_builder_select_agent')).toBe(expected);
	});

	it('enables deterministic Agent Builder model catalogs for eval threads', async () => {
		const service = createAdapterWithGatewayMock(vi.fn(), { telemetry: { track: vi.fn() } });
		const delegate = mock<InstanceAiBuilderDelegate>();
		const builderDelegateAdapter = mockBuilderModuleActive(delegate);

		service.createContext(mockUser, {
			threadId: 'thread-1',
			projectId: 'proj-1',
			getCredentialIdAllowlist: () => ['eval-credential'],
		});

		expect(builderDelegateAdapter.createDelegate).toHaveBeenCalledWith(
			mockUser,
			'proj-1',
			expect.any(Function),
			expect.anything(),
			{ useEvalModelCatalog: true },
		);
		const providerFor = builderDelegateAdapter.createDelegate.mock.calls[0][2] as (
			agentId: string,
		) => AgentCredentialProvider;
		const provider = providerFor('agent-42');
		builderDelegateAdapter.credentialProvider.list.mockResolvedValue([
			{ id: 'eval-credential', name: 'Eval', type: 'openAiApi' },
			{ id: 'other-eval-credential', name: 'Other eval', type: 'openAiApi' },
		]);
		expect(await provider.list()).toEqual([
			{ id: 'eval-credential', name: 'Eval', type: 'openAiApi' },
		]);
		expect(builderDelegateAdapter.builderService.createCredentialProvider).toHaveBeenCalledWith(
			mockUser,
			'proj-1',
			'agent-42',
		);
	});

	it('hands production threads the raw provider, built per target agent id', () => {
		const service = createAdapterWithGatewayMock(vi.fn(), { telemetry: { track: vi.fn() } });
		const builderDelegateAdapter = mockBuilderModuleActive(mock<InstanceAiBuilderDelegate>());

		// The turn environment always passes the callback. It returns undefined outside eval.
		service.createContext(mockUser, {
			threadId: 'thread-1',
			projectId: 'proj-1',
			getCredentialIdAllowlist: () => undefined,
		});

		const providerFor = builderDelegateAdapter.createDelegate.mock.calls[0][2] as (
			agentId: string,
		) => AgentCredentialProvider;
		expect(providerFor('agent-42')).toBe(builderDelegateAdapter.credentialProvider);
		expect(builderDelegateAdapter.builderService.createCredentialProvider).toHaveBeenCalledWith(
			mockUser,
			'proj-1',
			'agent-42',
		);
	});

	it('exposes the delegate unwrapped, so creation telemetry stays in AgentsService', async () => {
		const mockTelemetry = { track: vi.fn() };
		const service = createAdapterWithGatewayMock(vi.fn(), { telemetry: mockTelemetry });
		const delegate = mock<InstanceAiBuilderDelegate>();
		delegate.createAgent.mockResolvedValue({ agentId: 'agent-9', projectId: 'proj-1' });
		mockBuilderModuleActive(delegate);

		const context = service.createContext(mockUser, { threadId: 'thread-1', projectId: 'proj-1' });
		const created = await context.builderDelegate?.createAgent('New agent', {
			id: 'aBcDeFgHiJkLmNoP',
			adoptOnCollision: true,
		});

		expect(created).toEqual({ agentId: 'agent-9', projectId: 'proj-1' });
		// No wrapper means no re-declared signature that could drop an argument.
		expect(delegate.createAgent).toHaveBeenCalledWith('New agent', {
			id: 'aBcDeFgHiJkLmNoP',
			adoptOnCollision: true,
		});
		expect(mockTelemetry.track).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// createContext — run model wiring
// ---------------------------------------------------------------------------

describe('createContext — run model wiring', () => {
	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	// Guards the one link of the INS-948 fix that instance-ai's own unit tests
	// cannot see: the run's resolved (proxy-aware) model must land on the domain
	// context, where simulation fixture/classifier LLM calls read it as their
	// fallback on deployments without env model keys (cloud). Dropping this
	// wiring regresses silently — every simulated node degrades back to a
	// single empty pinned item.
	it('copies the host-resolved modelId onto the context', () => {
		const service = createAdapterWithGatewayMock(vi.fn());
		const modelId = {
			kind: 'endpoint' as const,
			id: 'anthropic/claude-opus-4-8' as const,
			url: 'https://proxy.example.com/anthropic/v1',
			apiKey: 'proxy-token',
		};

		const context = service.createContext(mockUser, { modelId });

		expect(context.modelId).toEqual(modelId);
	});

	it('leaves modelId undefined when the host does not resolve one', () => {
		const service = createAdapterWithGatewayMock(vi.fn());

		expect(service.createContext(mockUser).modelId).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// createContext — aiPreferenceService
// ---------------------------------------------------------------------------

describe('createContext: aiPreferenceService', () => {
	const user = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	function buildService() {
		const aiPreferenceService = mock<AiPreferenceService>();
		const logger = { error: vi.fn(), warn: vi.fn(), scoped: vi.fn().mockReturnThis() };
		const telemetry = { track: vi.fn() };
		const service = createAdapterWithGatewayMock(vi.fn(), {
			aiPreferenceService,
			logger,
			telemetry,
		});
		return { service, aiPreferenceService, logger, telemetry };
	}

	const preferenceSettings = mockInstance(AiPreferenceSettingsService, { isEnabled: true });

	afterEach(() => {
		Object.assign(preferenceSettings, { isEnabled: true });
	});

	it('is present while preferences are on', () => {
		const { service } = buildService();
		const context = service.createContext(user, { threadId: 't1' });
		expect(context.aiPreferenceService).toBeDefined();
	});

	it('is absent while preferences are off', () => {
		Object.assign(preferenceSettings, { isEnabled: false });
		const { service } = buildService();
		const context = service.createContext(user, { threadId: 't1' });
		expect(context.aiPreferenceService).toBeUndefined();
	});

	it('writes with source aia and returns the saved row', async () => {
		const { service, aiPreferenceService } = buildService();
		aiPreferenceService.create.mockResolvedValue({
			id: 'pref-1',
			content: 'Keep replies short.',
			userId: 'user-1',
			projectId: null,
		} as never);
		const context = service.createContext(user, { threadId: 't1' });

		const result = await context.aiPreferenceService!.create({
			content: 'Keep replies short.',
			scope: 'user',
		});

		expect(aiPreferenceService.create).toHaveBeenCalledWith(
			user,
			{ content: 'Keep replies short.', scope: 'user' },
			'aia',
		);
		expect(result).toEqual({
			ok: true,
			// The owner travels with the result: an edit from the card must name it.
			preference: {
				id: 'pref-1',
				content: 'Keep replies short.',
				scope: 'user',
				userId: 'user-1',
				projectId: null,
			},
		});
	});

	it.each([
		[new ConflictError('dup'), { reason: 'duplicate', message: 'dup' }],
		[
			new AiPreferenceScopeFullError('user', { limit: 50, actual: 50 }),
			{
				reason: 'scope_full',
				message: 'A user cannot hold more than 50 preferences',
				limit: 50,
				actual: 50,
			},
		],
		[new ForbiddenError('no'), { reason: 'not_permitted', message: 'no' }],
		// Any other 4xx is a refusal written for a person, so its text passes through.
		[new BadRequestError('no project'), { reason: 'failed', message: 'no project' }],
	])(
		'maps %s to a rejection the model can read, without throwing or logging',
		async (error, expected) => {
			const { service, aiPreferenceService, logger } = buildService();
			aiPreferenceService.create.mockRejectedValue(error);
			const context = service.createContext(user, { threadId: 't1' });

			const result = await context.aiPreferenceService!.create({ content: 'x', scope: 'user' });

			expect(result).toEqual({ ok: false, ...expected });
			expect(logger.error).not.toHaveBeenCalled();
		},
	);

	it.each([new Error('boom'), new InternalServerError('db down')])(
		'keeps the message of an unexpected fault internal and logs it: %s',
		async (error) => {
			const { service, aiPreferenceService, logger } = buildService();
			aiPreferenceService.create.mockRejectedValue(error);
			const context = service.createContext(user, { threadId: 't1' });

			const result = await context.aiPreferenceService!.create({ content: 'x', scope: 'user' });

			expect(result).toEqual({
				ok: false,
				reason: 'failed',
				message: 'The preference could not be saved.',
			});
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Saving an AI preference from the assistant failed',
				{ error },
			);
		},
	);

	// The row is committed before any event fires, so a telemetry fault must not turn
	// a saved preference into a failed one that the model retries into a duplicate.
	it('still reports the write as saved when telemetry throws afterwards', async () => {
		const { service, aiPreferenceService, telemetry } = buildService();
		aiPreferenceService.create.mockResolvedValue({
			id: 'pref-1',
			content: 'Keep replies short.',
		} as never);
		telemetry.track.mockImplementation(() => {
			throw new Error('telemetry down');
		});
		const context = service.createContext(user, { threadId: 't1' });

		const result = await context.aiPreferenceService!.create({
			content: 'Keep replies short.',
			scope: 'user',
		});

		expect(result).toEqual({
			ok: true,
			preference: { id: 'pref-1', content: 'Keep replies short.', scope: 'user' },
		});
		expect(aiPreferenceService.create).toHaveBeenCalledTimes(1);
	});

	it('fires shown, resolved(accepted), scope_accepted and saved on a successful write', async () => {
		const { service, aiPreferenceService, telemetry } = buildService();
		aiPreferenceService.create.mockResolvedValue({
			id: 'pref-1',
			content: 'Keep replies short.',
		} as never);
		const context = service.createContext(user, { threadId: 't1' });

		await context.aiPreferenceService!.create({ content: 'Keep replies short.', scope: 'user' });

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CONTEXT.PREFERENCE_CONFIRMATION_SHOWN,
			{ user_id: 'user-1', surface: 'aia', scope_type: 'user', text_length: 19 },
		);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CONTEXT.PREFERENCE_CONFIRMATION_RESOLVED,
			{
				user_id: 'user-1',
				surface: 'aia',
				outcome: 'accepted',
				scope_type: 'user',
				text_length: 19,
			},
		);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CONTEXT.PREFERENCE_SCOPE_ACCEPTED,
			{
				user_id: 'user-1',
				surface: 'aia',
				offered_scope: 'user',
				accepted_scope: 'user',
				scope_changed: false,
			},
		);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CONTEXT.ASSISTANT_SAVED_PREFERENCE,
			{
				user_id: 'user-1',
				surface: 'aia',
				scope_type: 'user',
				text_length: 19,
				replaced_existing: false,
			},
		);
	});

	it('fires write_rejected with the mapped reason, and nothing else, on a refused write', async () => {
		const { service, aiPreferenceService, telemetry } = buildService();
		aiPreferenceService.create.mockRejectedValue(new ConflictError('dup'));
		const context = service.createContext(user, { threadId: 't1' });

		await context.aiPreferenceService!.create({ content: 'Keep replies short.', scope: 'user' });

		expect(telemetry.track).toHaveBeenCalledTimes(1);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CONTEXT.PREFERENCE_WRITE_REJECTED,
			{
				user_id: 'user-1',
				surface: 'aia',
				reason: 'duplicate',
				scope_type: 'user',
				text_length: 19,
			},
		);
	});

	it.each(['blocked_by_admin', 'too_long', 'failed'] as const)(
		'recordRejection(%s) fires write_rejected directly, without calling create',
		(reason) => {
			const { service, aiPreferenceService, telemetry } = buildService();
			const context = service.createContext(user, { threadId: 't1' });

			context.aiPreferenceService!.recordRejection(reason, 19, 'user');

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CONTEXT.PREFERENCE_WRITE_REJECTED,
				{
					user_id: 'user-1',
					surface: 'aia',
					reason,
					scope_type: 'user',
					text_length: 19,
				},
			);
			expect(aiPreferenceService.create).not.toHaveBeenCalled();
		},
	);
});

describe('createCredentialAdapter', () => {
	describe('getCredentialTypeRestrictions', () => {
		const violation = {
			kind: 'credential-type-unavailable',
			checkId: 'credential-type-availability',
			message: 'Credential type "gmailOAuth2" is blocked by an instance policy',
			subject: 'gmailOAuth2',
			subjectType: 'credentialType',
			scope: 'instance',
			projectId: 'project-1',
			optInAvailable: false,
		};

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const spyOnRead = () =>
			vi.spyOn(Container.get(CredentialRestrictionsProviderProxy), 'getCredentialTypeRestrictions');

		const credentialServiceFor = (projectId?: string) => {
			const { service, mockUser } = createNodeAdapterServiceForTests([]);
			return service.createContext(mockUser, projectId ? { projectId } : undefined)
				.credentialService;
		};

		it('reads the policy of the thread project for the distinct types', async () => {
			const read = spyOnRead().mockResolvedValue(new Map([['gmailOAuth2', violation]]));

			const restrictions = await credentialServiceFor('project-1').getCredentialTypeRestrictions?.([
				'gmailOAuth2',
				'slackApi',
				'gmailOAuth2',
			]);

			expect(read).toHaveBeenCalledWith('project-1', ['gmailOAuth2', 'slackApi']);
			expect(restrictions).toEqual(new Map([['gmailOAuth2', violation]]));
		});

		it('reads the shared policy outside a project', async () => {
			const read = spyOnRead().mockResolvedValue(new Map());

			await credentialServiceFor().getCredentialTypeRestrictions?.(['gmailOAuth2']);

			expect(read).toHaveBeenCalledWith(null, ['gmailOAuth2']);
		});

		it('reads nothing for no types', async () => {
			const read = spyOnRead();

			expect(await credentialServiceFor('project-1').getCredentialTypeRestrictions?.([])).toEqual(
				new Map(),
			);
			expect(read).not.toHaveBeenCalled();
		});

		it('marks nothing when the policy read fails', async () => {
			spyOnRead().mockRejectedValue(new Error('policy read failed'));

			expect(
				await credentialServiceFor('project-1').getCredentialTypeRestrictions?.(['gmailOAuth2']),
			).toEqual(new Map());
		});
	});

	describe('test', () => {
		const storedCredential = { id: 'cred-1', name: 'Slack account', type: 'slackApi' };

		const adapterWith = (decryptForUse: ReturnType<typeof vi.fn>, test: ReturnType<typeof vi.fn>) =>
			createNodeAdapterServiceForTests([], {
				credentialsFinderService: {
					findCredentialForUser: vi.fn().mockResolvedValue(storedCredential),
				},
				credentialsService: { decryptForUse, test },
			});

		it('decrypts through the policy-checked path as the user', async () => {
			const decryptForUse = vi.fn().mockResolvedValue({ accessToken: 'secret' });
			const test = vi.fn().mockResolvedValue({ status: 'OK', message: 'ok' });
			const { credentialService, mockUser } = adapterWith(decryptForUse, test);

			await expect(credentialService.test('cred-1')).resolves.toEqual({
				success: true,
				message: 'ok',
			});
			expect(decryptForUse).toHaveBeenCalledWith(
				storedCredential,
				{ kind: 'user', user: mockUser },
				undefined,
			);
		});

		it('judges the policy on the project the thread is bound to', async () => {
			const decryptForUse = vi.fn().mockResolvedValue({});
			const test = vi.fn().mockResolvedValue({ status: 'OK', message: 'ok' });
			const { service, mockUser } = adapterWith(decryptForUse, test);
			const { credentialService } = service.createContext(mockUser, {
				projectId: 'team-project-1',
			});

			await credentialService.test('cred-1');

			expect(decryptForUse).toHaveBeenCalledWith(
				storedCredential,
				{ kind: 'user', user: mockUser },
				'team-project-1',
			);
		});

		it('does not run the test when the policy refuses the decrypt', async () => {
			const refusal = new Error('Credential type "slackApi" is blocked by an instance policy');
			const decryptForUse = vi.fn().mockRejectedValue(refusal);
			const test = vi.fn();
			const { credentialService } = adapterWith(decryptForUse, test);

			await expect(credentialService.test('cred-1')).rejects.toBe(refusal);
			expect(test).not.toHaveBeenCalled();
		});

		it('writes the stand-in URL into the credential field an eval target names', async () => {
			const decryptForUse = vi.fn().mockResolvedValue({ apiKey: 'secret' });
			const test = vi.fn().mockResolvedValue({ status: 'OK', message: 'ok' });
			const { service, mockUser } = adapterWith(decryptForUse, test);
			const { credentialService } = service.createContext(mockUser, {
				getCredentialTestTarget: () => ({
					credentialType: 'slackApi',
					baseUrl: 'http://stand-in.test:4100',
					urlField: 'url',
				}),
			});

			await credentialService.test('cred-1');

			expect(test).toHaveBeenCalledWith(
				mockUser.id,
				expect.objectContaining({
					data: { apiKey: 'secret', url: 'http://stand-in.test:4100' },
				}),
			);
		});

		it('tests the stored data unchanged when the thread has no target', async () => {
			const decryptForUse = vi.fn().mockResolvedValue({ apiKey: 'secret' });
			const test = vi.fn().mockResolvedValue({ status: 'OK', message: 'ok' });
			const { credentialService, mockUser } = adapterWith(decryptForUse, test);

			await credentialService.test('cred-1');

			expect(test).toHaveBeenCalledWith(
				mockUser.id,
				expect.objectContaining({ data: { apiKey: 'secret' } }),
			);
		});

		describe('eval bypass', () => {
			const headerAuthCredential = {
				id: 'cred-1',
				name: 'Acme API header',
				type: 'httpHeaderAuth',
			};

			/** A bypassed credential, with `hasConnectionTest` answering `testable` for its type. */
			const bypassedAdapter = (
				storedCredential: { id: string; name: string; type: string },
				testable: boolean,
			) => {
				const decryptForUse = vi.fn().mockResolvedValue({ name: 'Authorization', value: 'x' });
				const test = vi.fn().mockResolvedValue({
					status: 'Error',
					message: 'No testing function found for this credential.',
				});
				const hasConnectionTest = vi.fn().mockReturnValue(testable);
				const { service, mockUser } = createNodeAdapterServiceForTests([], {
					credentialsFinderService: {
						findCredentialForUser: vi.fn().mockResolvedValue(storedCredential),
					},
					credentialsService: { decryptForUse, test, hasConnectionTest },
				});
				const { credentialService } = service.createContext(mockUser, {
					shouldBypassCredentialTest: () => true,
				});
				return { credentialService, decryptForUse, test, hasConnectionTest };
			};

			// A synthetic pass on a type production cannot test tells the agent a credential
			// was verified when a user would have been told it cannot be.
			it('returns the real test result for a type with no connection test', async () => {
				const { credentialService, test, hasConnectionTest } = bypassedAdapter(
					headerAuthCredential,
					false,
				);

				await expect(credentialService.test('cred-1')).resolves.toEqual({
					success: false,
					message: 'No testing function found for this credential.',
				});
				expect(hasConnectionTest).toHaveBeenCalledWith('httpHeaderAuth');
				expect(test).toHaveBeenCalled();
			});

			it('resolves as passing without contacting the provider for a type with a connection test', async () => {
				const { credentialService, decryptForUse, test } = bypassedAdapter(
					{ id: 'cred-1', name: 'Slack account', type: 'slackApi' },
					true,
				);

				await expect(credentialService.test('cred-1')).resolves.toEqual({
					success: true,
					message: 'Connection tested successfully',
				});
				expect(decryptForUse).not.toHaveBeenCalled();
				expect(test).not.toHaveBeenCalled();
			});

			it('does not ask about testability when the thread bypasses nothing', async () => {
				const decryptForUse = vi.fn().mockResolvedValue({});
				const test = vi.fn().mockResolvedValue({ status: 'OK', message: 'ok' });
				const hasConnectionTest = vi.fn();
				const { credentialService } = createNodeAdapterServiceForTests([], {
					credentialsFinderService: {
						findCredentialForUser: vi.fn().mockResolvedValue(headerAuthCredential),
					},
					credentialsService: { decryptForUse, test, hasConnectionTest },
				});

				await credentialService.test('cred-1');

				expect(hasConnectionTest).not.toHaveBeenCalled();
			});
		});
	});

	describe('getCredentialFields', () => {
		it('marks the fields that hold a secret', async () => {
			const { credentialService } = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: {
					getCredential: () => ({
						type: {
							name: 'httpHeaderAuth',
							properties: [
								{ name: 'name', displayName: 'Name', type: 'string' },
								{
									name: 'value',
									displayName: 'Value',
									type: 'string',
									typeOptions: { password: true },
								},
							],
						},
					}),
					knownCredentials: { httpHeaderAuth: {} },
				},
			});

			expect(await credentialService.getCredentialFields!('httpHeaderAuth')).toEqual([
				{
					name: 'name',
					displayName: 'Name',
					type: 'string',
					required: false,
					description: undefined,
				},
				{
					name: 'value',
					displayName: 'Value',
					type: 'string',
					required: false,
					description: undefined,
					password: true,
				},
			]);
		});

		it('marks a json field whose values n8n hides', async () => {
			const { credentialService } = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: {
					getCredential: () => ({
						type: {
							name: 'httpCustomAuth',
							properties: [
								{
									name: 'json',
									displayName: 'JSON',
									type: 'json',
									typeOptions: { redactJsonLeaves: true },
								},
							],
						},
					}),
					knownCredentials: { httpCustomAuth: {} },
				},
			});

			expect(await credentialService.getCredentialFields!('httpCustomAuth')).toEqual([
				{
					name: 'json',
					displayName: 'JSON',
					type: 'json',
					required: false,
					description: undefined,
					redactJsonLeaves: true,
				},
			]);
		});
	});

	describe('getCredentialFillState', () => {
		/** An adapter over a credential type declaring `properties` and holding `data`. */
		const adapterFor = (
			properties: Array<Record<string, unknown>>,
			data: Record<string, unknown>,
		) =>
			createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: {
					getCredential: () => ({ type: { name: 'httpHeaderAuth', properties } }),
					knownCredentials: { httpHeaderAuth: {} },
				},
				credentialsFinderService: {
					findCredentialForUser: vi.fn().mockResolvedValue({
						id: 'cred-1',
						name: 'Header Auth account',
						type: 'httpHeaderAuth',
					}),
				},
				credentialsService: { decrypt: vi.fn().mockResolvedValue(data) },
			}).credentialService;

		const headerAuthProperties = [
			{ name: 'name', type: 'string' },
			{ name: 'value', type: 'string', typeOptions: { password: true } },
			{ name: 'useCustomAuth', type: 'notice' },
		];

		it('reports blank when every declared value field is empty', async () => {
			const credentialService = adapterFor(headerAuthProperties, { name: '', value: '' });

			await expect(credentialService.getCredentialFillState!('cred-1')).resolves.toBe('blank');
		});

		it('reports filled when a declared value field carries a value', async () => {
			const credentialService = adapterFor(headerAuthProperties, {
				name: 'Authorization',
				value: 'Bearer abc',
			});

			await expect(credentialService.getCredentialFillState!('cred-1')).resolves.toBe('filled');
		});

		it('reports blank when only a notice field is populated', async () => {
			// A notice carries no credential data, so it must never read as filled.
			const credentialService = adapterFor(headerAuthProperties, {
				name: '',
				value: '',
				useCustomAuth: 'some copy',
			});

			await expect(credentialService.getCredentialFillState!('cred-1')).resolves.toBe('blank');
		});

		// Types like Templated Custom Auth keep their secrets in one structured field,
		// so emptiness has to be judged inside the value, not just on the key.
		it.each([
			['an object with no entries', {}, 'blank'],
			['an object with entries', { api_key: 'abc' }, 'filled'],
			['an array with no entries', [], 'blank'],
			['a JSON string with no entries', '{}', 'blank'],
			['a JSON string with entries', '{"api_key":"abc"}', 'filled'],
		])('judges a structured field holding %s', async (_label, placeholderValues, expected) => {
			const credentialService = adapterFor(
				[
					{ name: 'placeholderValues', type: 'json' },
					{ name: 'testUrl', type: 'string' },
				],
				{ placeholderValues, testUrl: '' },
			);

			await expect(credentialService.getCredentialFillState!('cred-1')).resolves.toBe(expected);
		});

		it('reports unknown when the type declares no value fields to judge', async () => {
			const credentialService = adapterFor([{ name: 'notice', type: 'notice' }], {});

			await expect(credentialService.getCredentialFillState!('cred-1')).resolves.toBe('unknown');
		});

		it('reports unknown when the credential is not readable by the user', async () => {
			const credentialService = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: {
					getCredential: () => ({ type: { name: 'httpHeaderAuth', properties: [] } }),
					knownCredentials: {},
				},
				credentialsFinderService: { findCredentialForUser: vi.fn().mockResolvedValue(null) },
				credentialsService: { decrypt: vi.fn() },
			}).credentialService;

			await expect(credentialService.getCredentialFillState!('cred-1')).resolves.toBe('unknown');
		});
	});

	// A scope/setup answer has to be grounded in the credential's own docs page rather
	// than recalled, so every search result carries the URL to look up (AGENT-743).
	describe('searchCredentialTypes', () => {
		/** An adapter over one credential type declaring `documentationUrl`. */
		const adapterFor = (documentationUrl: string | undefined, { loadable = true } = {}) =>
			createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: {
					getCredential: () => {
						if (!loadable) throw new Error('not loadable');
						return { type: { name: 'slackApi', displayName: 'Slack API', documentationUrl } };
					},
					knownCredentials: { slackApi: {} },
				},
			}).credentialService;

		it('resolves a docs slug to the credential docs URL', async () => {
			const results = await adapterFor('slack').searchCredentialTypes!('slack');

			expect(results).toEqual([
				{
					type: 'slackApi',
					displayName: 'Slack API',
					documentationUrl: 'https://docs.n8n.io/integrations/builtin/credentials/slack/',
				},
			]);
		});

		// A few classes declare a full URL instead of a slug; it must not be re-prefixed.
		it('passes a full documentation URL through unchanged', async () => {
			const url = 'https://docs.n8n.io/integrations/builtin/credentials/qdrant/';
			const results = await adapterFor(url).searchCredentialTypes!('slack');

			expect(results[0].documentationUrl).toBe(url);
		});

		it('omits the URL when the type declares none', async () => {
			const results = await adapterFor(undefined).searchCredentialTypes!('slack');

			expect(results[0]).not.toHaveProperty('documentationUrl');
		});

		it('still returns a match when the class will not load, without a URL', async () => {
			const results = await adapterFor('slack', { loadable: false }).searchCredentialTypes!(
				'slack',
			);

			expect(results).toEqual([{ type: 'slackApi', displayName: 'slackApi' }]);
		});

		describe('with several types', () => {
			// xAiApi takes its host from the default of the property its test URL names.
			const types: Record<string, Record<string, unknown>> = {
				xAiApi: {
					displayName: 'xAI',
					authenticate: { type: 'generic', properties: {} },
					properties: [{ name: 'url', default: 'https://api.x.ai/v1' }],
					test: { request: { baseURL: '={{ $credentials.url }}', url: '/models' } },
				},
				slackApi: { displayName: 'Slack API' },
			};
			const search = async (query: string) => {
				const { credentialService } = createNodeAdapterServiceForTests([], {
					loadNodesAndCredentials: {
						getCredential: (name: string) => ({ type: { name, ...types[name] } }),
						knownCredentials: { xAiApi: {}, slackApi: {} },
					},
				});
				const results = await credentialService.searchCredentialTypes!(query);
				return results.map((result) => result.type);
			};

			// "xai grok" names the xAI service, but no type contains the whole phrase.
			it('finds a type when one word of a multi-word query matches', async () => {
				expect(await search('xai grok')).toEqual(['xAiApi']);
			});

			it('returns only the types that match the most words', async () => {
				// "api" alone matches both types. "xai" decides.
				expect(await search('xai api')).toEqual(['xAiApi']);
			});

			it('finds a type by the API host or URL that the build check maps to it', async () => {
				expect(await search('api.x.ai')).toEqual(['xAiApi']);
				expect(await search('https://api.x.ai/v1/chat/completions')).toEqual(['xAiApi']);
			});
		});
	});

	describe('isTestable', () => {
		// A versioned node whose `testedBy` sits only on the versions named in `testedByOn`.
		const loaderWithTestedByOn = (testedByOn: number[]) => {
			const descriptionFor = (version: number) => ({
				description: {
					credentials: [
						{
							name: 'kafka',
							...(testedByOn.includes(version) ? { testedBy: 'kafkaConnectionTest' } : {}),
						},
					],
				},
			});

			return {
				// No class-level `test`, so resolution falls through to the nodes.
				getCredential: () => ({ type: { name: 'kafka' } }),
				knownCredentials: { kafka: { supportedNodes: ['kafka'] } },
				getNode: () => ({
					type: { nodeVersions: { 1: descriptionFor(1), 2: descriptionFor(2) } },
				}),
			};
		};

		it('finds a test declared only on an older node version', async () => {
			// Regression guard: reading a single version reported Kafka as untestable once v2
			// registered without `testedBy`, which silently disabled its connection test.
			const { credentialService } = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: loaderWithTestedByOn([1]),
			});

			expect(credentialService.isTestable).toBeDefined();
			await expect(credentialService.isTestable!('kafka')).resolves.toBe(true);
		});

		it('is false when no registered version declares a test', async () => {
			const { credentialService } = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: loaderWithTestedByOn([]),
			});

			await expect(credentialService.isTestable!('kafka')).resolves.toBe(false);
		});
	});

	describe('getAiGatewayWallet', () => {
		const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

		function credentialServiceForWallet(overrides?: { enabled?: boolean; getWallet?: Mock }) {
			const adapter = createAdapterWithGatewayMock(vi.fn(), overrides);
			return adapter.createContext(mockUser).credentialService;
		}

		it('returns null when Connect is off', async () => {
			const getWallet = vi.fn();
			const credentialService = credentialServiceForWallet({ enabled: false, getWallet });

			await expect(credentialService.getAiGatewayWallet!()).resolves.toBeNull();
			expect(getWallet).not.toHaveBeenCalled();
		});

		it('returns null when getWallet throws', async () => {
			const credentialService = credentialServiceForWallet({
				getWallet: vi.fn().mockRejectedValue(new Error('network')),
			});

			await expect(credentialService.getAiGatewayWallet!()).resolves.toBeNull();
		});

		it('returns balance: 0 as-is', async () => {
			const wallet = { balance: 0, budget: 10, hasEverToppedUp: false };
			const getWallet = vi.fn().mockResolvedValue(wallet);
			const credentialService = credentialServiceForWallet({ getWallet });

			await expect(credentialService.getAiGatewayWallet!()).resolves.toEqual(wallet);
			expect(getWallet).toHaveBeenCalledWith('user-1');
		});
	});

	describe('credentialTypeExists', () => {
		const loader = {
			knownCredentials: { gmailOAuth2: {} },
			getCredential: (type: string) => {
				// Runtime-registered types resolve through a loader without being in
				// knownCredentials (e.g. MCP registry).
				if (type === 'linearMcpOAuth2Api') return { type: { name: type } };
				throw new Error(`Unrecognized credential type: ${type}`);
			},
		};

		it('is true for a known credential type', async () => {
			const { credentialService } = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: loader,
			});

			await expect(credentialService.credentialTypeExists!('gmailOAuth2')).resolves.toBe(true);
		});

		it('is true for a runtime-registered type resolvable only via getCredential', async () => {
			const { credentialService } = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: loader,
			});

			await expect(credentialService.credentialTypeExists!('linearMcpOAuth2Api')).resolves.toBe(
				true,
			);
		});

		it('is false for an unregistered type', async () => {
			const { credentialService } = createNodeAdapterServiceForTests([], {
				loadNodesAndCredentials: loader,
			});

			await expect(credentialService.credentialTypeExists!('gmailOAuth2Api')).resolves.toBe(false);
		});
	});
});

describe('createContext — skill service wiring', () => {
	const mockUser = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([
		{
			name: 'wires skills when the skills gate is on',
			skillsEnabled: true,
			agentsEnabled: true,
			expected: true,
		},
		{
			name: 'wires skills when Settings > Agents is off',
			skillsEnabled: true,
			agentsEnabled: false,
			expected: true,
		},
		{
			name: 'omits skills when the skills gate is off',
			skillsEnabled: false,
			agentsEnabled: true,
			expected: false,
		},
	])('$name', ({ skillsEnabled, agentsEnabled, expected }) => {
		const skillService = mock<InstanceAiSkillService>();
		const moduleRegistry = {
			isActive: vi.fn().mockReturnValue(true),
			settings: new Map([['agents', { enabled: agentsEnabled }]]),
		};
		vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
			if (token === ModuleRegistry) return moduleRegistry;
			if (token === SkillsGate) return { isEnabled: skillsEnabled };
			if (token === InstanceAiSkillsAdapterService) {
				return { createService: vi.fn().mockReturnValue(skillService) };
			}
			if (token === InstanceAiBuilderDelegateAdapterService) return { createDelegate: vi.fn() };
			if (token === WorkflowEngineDefaults) return { getSetup: () => engineV1Setup };
			throw new Error(`Unexpected Container.get call in test: ${String(token)}`);
		});
		const service = createAdapterWithGatewayMock(vi.fn());

		const context = service.createContext(mockUser, { threadId: 'thread-1', projectId: 'proj-1' });

		expect(context.skillService).toBe(expected ? skillService : undefined);
	});

	it.each([true, false])(
		'passes Assistant skills %s to the skills adapter',
		(assistantSkillsEnabled) => {
			const createService = vi.fn().mockReturnValue(mock<InstanceAiSkillService>());
			vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
				if (token === ModuleRegistry) {
					return {
						isActive: vi.fn().mockReturnValue(true),
						settings: new Map([['agents', { enabled: true }]]),
					};
				}
				if (token === SkillsGate) return { isEnabled: true };
				if (token === InstanceAiSkillsAdapterService) return { createService };
				if (token === InstanceAiBuilderDelegateAdapterService) return { createDelegate: vi.fn() };
				if (token === WorkflowEngineDefaults) return { getSetup: () => engineV1Setup };
				throw new Error(`Unexpected Container.get call in test: ${String(token)}`);
			});
			const service = createAdapterWithGatewayMock(vi.fn());

			service.createContext(mockUser, { threadId: 'thread-1', assistantSkillsEnabled });

			expect(createService).toHaveBeenCalledWith(
				mockUser,
				assistantSkillsEnabled,
				undefined,
				undefined,
			);
		},
	);

	it('passes skill sources and workflows in skills on to the skills adapter', () => {
		const createService = vi.fn().mockReturnValue(mock<InstanceAiSkillService>());
		vi.spyOn(Container, 'get').mockImplementation((token: unknown) => {
			if (token === ModuleRegistry) {
				return {
					isActive: vi.fn().mockReturnValue(true),
					settings: new Map([['agents', { enabled: true }]]),
				};
			}
			if (token === SkillsGate) return { isEnabled: true };
			if (token === InstanceAiSkillsAdapterService) return { createService };
			if (token === InstanceAiBuilderDelegateAdapterService) return { createDelegate: vi.fn() };
			if (token === WorkflowEngineDefaults) return { getSetup: () => engineV1Setup };
			throw new Error(`Unexpected Container.get call in test: ${String(token)}`);
		});
		const service = createAdapterWithGatewayMock(vi.fn());

		service.createContext(mockUser, {
			threadId: 'thread-1',
			skillSourcesEnabled: true,
			workflowsInSkillsEnabled: true,
		});

		expect(createService).toHaveBeenCalledWith(mockUser, false, true, true);
	});
});

describe('createContext: customMcpServerService', () => {
	function mockMcpServersModule(active: boolean) {
		const servers = mock<McpServersService>();
		const tools = mock<McpServerToolsService>();
		const registry = { isActive: (name: string) => active && name === 'mcp-servers' };
		const get = Container.get.bind(Container);
		vi.spyOn(Container, 'get').mockImplementation(((token: Parameters<typeof get>[0]) => {
			if (token === InstanceAiCustomMcpServersAdapterService) {
				return new InstanceAiCustomMcpServersAdapterService(registry as unknown as ModuleRegistry);
			}
			if (token === McpServersService) return servers;
			if (token === McpServerToolsService) return tools;
			if (token === CustomMcpServersGate) return { assertEnabled: async () => {} };
			return get(token);
		}) as typeof get);
		return { servers, tools };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		mockedUserHasScopes.mockResolvedValue(true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([
		{ name: 'the flag is off', enabled: false, active: true },
		{ name: 'the module is inactive', enabled: true, active: false },
	])('omits the service when $name', ({ enabled, active }) => {
		mockMcpServersModule(active);

		const { context } = createDataTableAdapterForTests({
			projectId: 'project-1',
			customMcpServersEnabled: enabled,
		});

		expect(context.customMcpServerService).toBeUndefined();
	});

	it('creates a server in the bound project with the create scope and the Assistant source', async () => {
		const { servers } = mockMcpServersModule(true);
		const { context, mockUser } = createDataTableAdapterForTests({
			projectId: 'project-1',
			threadId: 'thread-1',
			customMcpServersEnabled: true,
		});

		await context.customMcpServerService?.create({ name: 'Marketing Tools' });

		expect(mockedUserHasScopes).toHaveBeenCalledWith(mockUser, ['mcpServer:create'], false, {
			projectId: 'project-1',
		});
		expect(servers.create).toHaveBeenCalledWith(
			'project-1',
			{ name: 'Marketing Tools', slug: 'marketing-tools', description: '' },
			{ userId: 'user-1', source: 'assistant', threadId: 'thread-1' },
		);
	});

	it('refuses a write to another project of a bound conversation', async () => {
		const { servers } = mockMcpServersModule(true);
		const { context } = createDataTableAdapterForTests({
			projectId: 'project-1',
			customMcpServersEnabled: true,
		});

		await expect(
			context.customMcpServerService?.create({ projectId: 'project-2', name: 'Marketing Tools' }),
		).rejects.toThrow();
		expect(servers.create).not.toHaveBeenCalled();
	});

	describe('without a bound project', () => {
		const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
		const PERMISSION_ERROR = 'User does not have the required permissions in this project';

		function createService() {
			const { context, mockUser } = createDataTableAdapterForTests({
				customMcpServersEnabled: true,
			});
			const service = context.customMcpServerService;
			if (!service) throw new Error('The service must be wired while the flag is on.');
			return { service, mockUser };
		}

		it('refuses each action in a project where the user has no mcpServer scope', async () => {
			const { servers, tools } = mockMcpServersModule(true);
			mockedUserHasScopes.mockResolvedValue(false);
			const { service } = createService();
			const ref = { serverId: SERVER_ID, projectId: 'project-2' };

			await expect(service.get(ref)).rejects.toThrow(PERMISSION_ERROR);
			await expect(service.delete(ref)).rejects.toThrow(PERMISSION_ERROR);
			await expect(service.addTools(ref, ['workflow-1'])).rejects.toThrow(PERMISSION_ERROR);
			await expect(service.assertCanWrite('project-2', 'update')).rejects.toThrow(PERMISSION_ERROR);

			expect(servers.get).not.toHaveBeenCalled();
			expect(servers.delete).not.toHaveBeenCalled();
			expect(tools.addWorkflowTools).not.toHaveBeenCalled();
		});

		it('checks the scope in each project on its own', async () => {
			const { servers } = mockMcpServersModule(true);
			servers.list.mockResolvedValue([]);
			mockedUserHasScopes.mockImplementation(
				async (_user, _scopes, _global, options) => options?.projectId === 'project-1',
			);
			const { service, mockUser } = createService();

			await expect(service.list('project-2')).rejects.toThrow(PERMISSION_ERROR);
			await expect(service.list('project-1')).resolves.toEqual([]);
			expect(servers.list).toHaveBeenCalledTimes(1);
			expect(servers.list).toHaveBeenCalledWith('project-1', mockUser);
		});

		it('creates a server in the personal project when no project is given', async () => {
			const { servers } = mockMcpServersModule(true);
			const { service, mockUser } = createService();

			await service.create({ name: 'Marketing Tools' });

			expect(mockedUserHasScopes).toHaveBeenCalledWith(mockUser, ['mcpServer:create'], false, {
				projectId: 'personal-project-id',
			});
			expect(servers.create).toHaveBeenCalledWith(
				'personal-project-id',
				expect.anything(),
				expect.anything(),
			);
		});
	});
});

describe('createContext: appService', () => {
	const APP_ID = '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f70';
	const APP: AppResponse = {
		id: APP_ID,
		projectId: 'project-1',
		name: 'Todos',
		namespace: 'todos',
		draftVersionId: null,
		publishedVersionId: null,
		publishedUrl: null,
		createdAt: '2026-11-27T00:00:00.000Z',
		updatedAt: '2026-11-27T00:00:00.000Z',
	};

	function mockAppsModule(active: boolean) {
		const apps = mock<AppsService>();
		apps.createApp.mockResolvedValue(APP);
		apps.getApp.mockResolvedValue(APP);
		apps.listApps.mockResolvedValue({ data: [APP], count: 1 });
		apps.appUrl.mockImplementation((namespace) => `https://${namespace}.apps.example.com`);
		const sources = mock<AppSourceArchiveService>();
		const bindings = mock<AppBindingsService>();
		const get = Container.get.bind(Container);
		vi.spyOn(Container, 'get').mockImplementation(((token: Parameters<typeof get>[0]) => {
			if (token === ModuleRegistry) {
				return { isActive: (name: string) => active && name === 'apps', settings: new Map() };
			}
			if (token === AppsService) return apps;
			if (token === AppSourceArchiveService) return sources;
			if (token === AppBindingsService) return bindings;
			return get(token);
		}) as typeof get);
		return { apps, sources, bindings };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		mockedUserHasScopes.mockResolvedValue(true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it.each([
		{ name: 'the apps module is inactive', active: false, projectId: 'project-1' },
		{ name: 'the run has no bound project', active: true, projectId: undefined },
	])('omits the app service when $name', ({ active, projectId }) => {
		mockAppsModule(active);

		expect(createDataTableAdapterForTests({ projectId }).context.appService).toBeUndefined();
	});

	it('creates apps in the bound project with the create scope', async () => {
		const { apps } = mockAppsModule(true);
		const { context, mockUser } = createDataTableAdapterForTests({
			projectId: 'project-1',
			threadId: 'thread-1',
		});

		await context.appService?.createApp({
			name: 'Todos',
			namespace: 'todos',
			id: APP_ID,
		});

		expect(mockedUserHasScopes).toHaveBeenCalledWith(mockUser, ['app:create'], false, {
			projectId: 'project-1',
		});
		expect(apps.createApp).toHaveBeenCalledWith(
			'project-1',
			{ name: 'Todos', namespace: 'todos' },
			{ id: APP_ID, actor: { userId: 'user-1', threadId: 'thread-1' } },
		);
	});

	it('creates the app with the next numbered namespace when the namespace is taken', async () => {
		const { apps } = mockAppsModule(true);
		const created = mock<AppResponse>({ id: APP_ID, namespace: 'todos-3' });
		apps.createApp
			.mockRejectedValueOnce(new ConflictError('An app already uses this namespace.'))
			.mockRejectedValueOnce(new ConflictError('An app already uses this namespace.'))
			.mockResolvedValueOnce(created);
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });

		await expect(
			context.appService?.createApp({ name: 'Todos', namespace: 'todos' }),
		).resolves.toMatchObject({
			id: APP_ID,
			namespace: 'todos-3',
			url: 'https://todos-3.apps.example.com',
		});

		expect(apps.createApp.mock.calls.map(([, dto]) => dto.namespace)).toEqual([
			'todos',
			'todos-2',
			'todos-3',
		]);
	});

	it('keeps numbered namespaces within the namespace length limit of the instance', async () => {
		const { apps } = mockAppsModule(true);
		apps.maxNamespaceLength.mockReturnValue(9);
		apps.createApp
			.mockRejectedValueOnce(new ConflictError('An app already uses this namespace.'))
			.mockResolvedValueOnce(mock<AppResponse>({ id: APP_ID }));
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });

		await context.appService?.createApp({ name: 'Todo list', namespace: 'todo-list' });

		expect(apps.createApp.mock.calls.map(([, dto]) => dto.namespace)).toEqual([
			'todo-list',
			'todo-li-2',
		]);
	});

	it('reports a taken namespace when every numbered namespace is taken too', async () => {
		const { apps } = mockAppsModule(true);
		apps.createApp.mockRejectedValue(new ConflictError('An app already uses this namespace.'));
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });

		const created = context.appService?.createApp({ name: 'Todos', namespace: 'todos' });

		await expect(created).rejects.toBeInstanceOf(AppNamespaceTakenError);
		await expect(created).rejects.toThrow('An app already uses the namespace "todos".');
		expect(apps.createApp).toHaveBeenCalledTimes(21);
	});

	it('passes other create failures through unchanged', async () => {
		const { apps } = mockAppsModule(true);
		const failure = new BadRequestError('App IDs must be UUIDs.');
		apps.createApp.mockRejectedValue(failure);
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });

		await expect(context.appService?.createApp({ name: 'Todos', namespace: 'todos' })).rejects.toBe(
			failure,
		);
	});

	it('exports with the read scope and commits with the update scope', async () => {
		const { sources } = mockAppsModule(true);
		const { context, mockUser } = createDataTableAdapterForTests({
			projectId: 'project-1',
			threadId: 'thread-1',
		});
		const archive = Buffer.from('archive');

		await context.appService?.exportDraft(APP_ID);
		await context.appService?.commit(APP_ID, 'v1', archive, 'Label');

		expect(mockedUserHasScopes).toHaveBeenNthCalledWith(1, mockUser, ['app:read'], false, {
			projectId: 'project-1',
		});
		expect(mockedUserHasScopes).toHaveBeenNthCalledWith(2, mockUser, ['app:update'], false, {
			projectId: 'project-1',
		});
		expect(sources.exportDraft).toHaveBeenCalledWith('project-1', APP_ID);
		expect(sources.commit).toHaveBeenCalledWith('project-1', APP_ID, 'v1', archive, 'Label', {
			userId: 'user-1',
			threadId: 'thread-1',
		});
	});

	it('reads the draft bindings with their types and the SDK with the read scope', async () => {
		const { sources, bindings } = mockAppsModule(true);
		const { context, mockUser } = createDataTableAdapterForTests({
			projectId: 'project-1',
			branchReadOnly: true,
		});
		bindings.getBindings.mockResolvedValue({
			versionId: 'v1',
			bindings: [
				{
					key: 'tasks',
					kind: 'dataTable',
					dataTableId: 't1',
					permissions: ['read'],
					name: 'Tasks',
					columns: [],
					row: { type: 'object', properties: { title: { type: 'string' } } },
				},
			],
			warnings: [],
		});
		sources.exportSdk.mockResolvedValue(Buffer.from('sdk'));

		const result = await context.appService?.getBindings(APP_ID);
		const sdk = await context.appService?.exportSdk();

		expect(bindings.getBindings).toHaveBeenCalledWith('project-1', APP_ID);
		expect(renderBindingTypes).toHaveBeenCalledWith(result?.bindings);
		expect(result).toMatchObject({ versionId: 'v1', warnings: [], types: '// Generated by n8n' });
		expect(sdk).toEqual(Buffer.from('sdk'));
		expect(mockedUserHasScopes).toHaveBeenNthCalledWith(1, mockUser, ['app:read'], false, {
			projectId: 'project-1',
		});
		expect(mockedUserHasScopes).toHaveBeenNthCalledWith(2, mockUser, ['app:read'], false, {
			projectId: 'project-1',
		});
	});

	it('saves bindings as the acting user with the update scope', async () => {
		const { bindings } = mockAppsModule(true);
		const { context, mockUser } = createDataTableAdapterForTests({
			projectId: 'project-1',
			threadId: 'thread-1',
		});
		const workflow = { key: 'submit', kind: 'workflow' as const, workflowId: 'w1' };
		bindings.setBindings.mockResolvedValue({ versionId: 'v2', bindings: [], warnings: [] });

		const result = await context.appService?.setBindings(APP_ID, null, [workflow]);

		expect(mockedUserHasScopes).toHaveBeenCalledWith(mockUser, ['app:update'], false, {
			projectId: 'project-1',
		});
		expect(bindings.setBindings).toHaveBeenCalledWith(
			mockUser,
			'project-1',
			APP_ID,
			null,
			[workflow],
			{ threadId: 'thread-1', source: 'assistant' },
		);
		expect(result).toMatchObject({ versionId: 'v2', types: '// Generated by n8n' });
	});

	it('describes a binding as the acting user with the update scope', async () => {
		const { bindings } = mockAppsModule(true);
		const { context, mockUser } = createDataTableAdapterForTests({ projectId: 'project-1' });
		const workflow = { key: 'submit', kind: 'workflow' as const, workflowId: 'w1' };
		bindings.describeBinding.mockResolvedValue({
			...workflow,
			name: 'Submit form',
			published: true,
			input: {},
			output: {},
		});

		const result = await context.appService?.describeBinding(workflow);

		expect(mockedUserHasScopes).toHaveBeenCalledWith(mockUser, ['app:update'], false, {
			projectId: 'project-1',
		});
		expect(bindings.describeBinding).toHaveBeenCalledWith(mockUser, 'project-1', workflow);
		expect(result).toEqual({ name: 'Submit form' });
	});

	it.each([
		{ name: 'duplicate keys', baseVersionId: null, keys: ['submit', 'submit'] },
		{ name: 'an invalid base version', baseVersionId: 'v1', keys: ['submit'] },
	])('rejects bindings with $name before it saves', async ({ baseVersionId, keys }) => {
		const { bindings } = mockAppsModule(true);
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });

		await expect(
			context.appService?.setBindings(
				APP_ID,
				baseVersionId,
				keys.map((key) => ({ key, kind: 'workflow' as const, workflowId: 'w1' })),
			),
		).rejects.toThrow();
		expect(bindings.setBindings).not.toHaveBeenCalled();
	});

	it('blocks binding changes on a protected instance', async () => {
		const { bindings } = mockAppsModule(true);
		const { context } = createDataTableAdapterForTests({
			projectId: 'project-1',
			branchReadOnly: true,
		});
		const workflow = { key: 'submit', kind: 'workflow' as const, workflowId: 'w1' };

		await expect(context.appService?.describeBinding(workflow)).rejects.toThrow(
			'Cannot modify apps on a protected instance.',
		);
		await expect(context.appService?.setBindings(APP_ID, null, [])).rejects.toThrow(
			'Cannot modify apps on a protected instance.',
		);
		expect(bindings.describeBinding).not.toHaveBeenCalled();
		expect(bindings.setBindings).not.toHaveBeenCalled();
	});

	it('lists apps with the list scope, also on a protected instance', async () => {
		const { apps } = mockAppsModule(true);
		const { context, mockUser } = createDataTableAdapterForTests({
			projectId: 'project-1',
			branchReadOnly: true,
		});

		await context.appService?.listApps({ name: 'Todo' });

		expect(mockedUserHasScopes).toHaveBeenCalledWith(mockUser, ['app:list'], false, {
			projectId: 'project-1',
		});
		expect(apps.listApps).toHaveBeenCalledWith(
			'project-1',
			expect.objectContaining({ name: 'Todo', take: 50 }),
		);
	});

	it('adds the app address to each app, also before it is published', async () => {
		mockAppsModule(true);
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });
		const expected = { ...APP, url: 'https://todos.apps.example.com', publishedUrl: null };

		expect(await context.appService?.createApp({ name: 'Todos', namespace: 'todos' })).toEqual(
			expected,
		);
		expect(await context.appService?.getApp(APP_ID)).toEqual(expected);
		expect(await context.appService?.findApp(APP_ID)).toEqual(expected);
		expect(await context.appService?.listApps({})).toEqual({ data: [expected], count: 1 });
	});

	it('finds no app only when the app does not exist', async () => {
		const { apps } = mockAppsModule(true);
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });

		apps.getApp.mockRejectedValueOnce(new NotFoundError('App not found'));
		expect(await context.appService?.findApp(APP_ID)).toBeUndefined();

		apps.getApp.mockRejectedValueOnce(new Error('Database unavailable'));
		await expect(context.appService?.findApp(APP_ID)).rejects.toThrow('Database unavailable');
	});

	it('does not commit without the update scope', async () => {
		const { sources } = mockAppsModule(true);
		mockedUserHasScopes.mockResolvedValue(false);
		const { context } = createDataTableAdapterForTests({ projectId: 'project-1' });

		await expect(
			context.appService?.commit(APP_ID, 'v1', Buffer.from('archive'), 'Label'),
		).rejects.toThrow('User does not have the required permissions in this project');
		expect(sources.commit).not.toHaveBeenCalled();
	});

	it('blocks app changes on a protected instance and still allows reads', async () => {
		const { sources } = mockAppsModule(true);
		const { context } = createDataTableAdapterForTests({
			projectId: 'project-1',
			branchReadOnly: true,
		});

		await expect(
			context.appService?.commit(APP_ID, 'v1', Buffer.from('archive'), 'Label'),
		).rejects.toThrow('Cannot modify apps on a protected instance.');
		await context.appService?.exportDraft(APP_ID);
		expect(sources.commit).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// createContext — agentFeedbackService
// ---------------------------------------------------------------------------

describe('createContext: agentFeedbackService', () => {
	const user = { id: 'user-1', role: { slug: 'global:member' } } as unknown as User;

	function buildService({ diagnosticsEnabled = true } = {}) {
		const logger = { error: vi.fn(), warn: vi.fn(), scoped: vi.fn().mockReturnThis() };
		const telemetry = { track: vi.fn() };
		const service = createAdapterWithGatewayMock(vi.fn(), {
			logger,
			telemetry,
			diagnosticsEnabled,
		});
		return { service, telemetry };
	}

	it('is present when telemetry is enabled', () => {
		const { service } = buildService();
		expect(service.createContext(user, { threadId: 't1' }).agentFeedbackService).toBeDefined();
	});

	it('is absent when telemetry is disabled', () => {
		const { service } = buildService({ diagnosticsEnabled: false });
		expect(service.createContext(user, { threadId: 't1' }).agentFeedbackService).toBeUndefined();
	});

	it('tracks the feedback as a registered telemetry event', () => {
		const { service, telemetry } = buildService();
		const context = service.createContext(user, { threadId: 't1' });

		context.agentFeedbackService!.send({
			category: 'bug',
			severity: 'blocked',
			summary: 'build_workflow rejects valid code with the same error.',
			toolName: 'build-workflow',
			threadId: 't1',
			runId: 'r1',
		});

		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.ASSISTANT_SENT_FEEDBACK,
			{
				user_id: 'user-1',
				thread_id: 't1',
				run_id: 'r1',
				category: 'bug',
				severity: 'blocked',
				summary: 'build_workflow rejects valid code with the same error.',
				tool_name: 'build-workflow',
			},
		);
	});

	it('removes secrets from the summary before it tracks the event', () => {
		const { service, telemetry } = buildService();
		const context = service.createContext(user, { threadId: 't1' });

		context.agentFeedbackService!.send({
			category: 'bug',
			severity: 'minor',
			summary: 'The API key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 failed.',
			threadId: 't1',
			runId: 'r1',
		});

		const [, properties] = telemetry.track.mock.calls[0];
		expect(JSON.stringify(properties)).not.toContain(
			'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
		);
	});

	it('removes a secret that crosses the summary length cap, then cuts the summary', () => {
		const { service, telemetry } = buildService();
		const context = service.createContext(user, { threadId: 't1' });
		const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';

		context.agentFeedbackService!.send({
			category: 'bug',
			severity: 'minor',
			summary: `${'x'.repeat(990)} ${secret} ${'y'.repeat(500)}`,
			threadId: 't1',
			runId: 'r1',
		});

		const [, properties] = telemetry.track.mock.calls[0];
		const { summary } = properties as { summary: string };
		expect(summary).not.toContain('sk-ant-api03-abcdefghij');
		expect(summary.length).toBeLessThanOrEqual(1003);
	});

	it('removes secrets from the tool name before it tracks the event', () => {
		const { service, telemetry } = buildService();
		const context = service.createContext(user, { threadId: 't1' });

		context.agentFeedbackService!.send({
			category: 'bug',
			severity: 'minor',
			summary: 'A tool failed.',
			toolName: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
			threadId: 't1',
			runId: 'r1',
		});

		const [, properties] = telemetry.track.mock.calls[0];
		expect(JSON.stringify(properties)).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
	});
});
