import type { Mock } from 'vitest';

import {
	agentToolNode,
	agentToolWorkflow,
	mcpToolWorkflow,
} from '../../../__tests__/agent-tool-workflow';
import { executeTool } from '../../../__tests__/tool-test-utils';
import { applyApprovalReview } from '../../../approval-review/approval-review';
import { createToolRegistry } from '../../../tool-registry';
import { createDomainAccessTracker, type DomainAccessTracker } from '../../../domain-access';
import { successfulVerification } from '../../../__tests__/verification-fixtures';
import type { WorkflowLoopStorage } from '../../../storage/workflow-loop-storage';
import type {
	InstanceAiDataTableService,
	InstanceAiWorkflowService,
	OrchestrationContext,
	ResolvedNodeParametersResult,
	WorkflowTaskService,
} from '../../../types';
import { createRemediation, MAX_VERIFY_ATTEMPTS } from '../../../workflow-loop/remediation';
import { deriveWorkflowVerificationObligationFromOutcome } from '../../../workflow-loop/verification-obligation';
import type {
	VerificationClaim,
	WorkflowBuildOutcome,
} from '../../../workflow-loop/workflow-loop-state';
import { WorkflowTaskCoordinator } from '../../../workflow-loop/workflow-task-service';
import { CREDENTIALLESS_AI_ROOT_SIMULATION_REASON } from '../../workflows/plan-verification-simulation';
import { emitWorkflowVerificationMetric } from '../verification/verification-metric';
import { createVerifyBuiltWorkflowTool } from '../verify-built-workflow.tool';

vi.mock('../verification/verification-metric', () => ({
	emitWorkflowVerificationMetric: vi.fn(async () => await Promise.resolve()),
}));

type VerifyBuiltWorkflowOutput = {
	success: boolean;
	resolvedWorkItemId?: string;
	error?: string;
	executionId?: string;
	status?: string;
	nodesExecuted?: string[];
	nodePreviews?: Array<{
		nodeName: string;
		itemCount?: number;
		preview: string;
		truncated: boolean;
		chars: number;
		simulated?: boolean;
	}>;
	simulatedNodes?: Array<{ nodeName: string; reason: string }>;
	simulationNote?: string;
	resolvedParameterWarnings?: Array<{
		nodeName: string;
		executionId?: string;
		path: string;
		raw: string;
		issue: 'empty' | 'failed';
		detail?: string;
	}>;
	skippedParameterChecks?: Array<{
		nodeName: string;
		executionId?: string;
		reason: string;
	}>;
	skippedParameterCheckCount?: number;
	lastNodeExecuted?: string;
	nodesNotReached?: string[];
	nodeErrors?: Array<{ nodeName: string; message?: string }>;
	coverageNote?: string;
	emptyOutputNote?: string;
	liveStateNote?: string;
	claim?: VerificationClaim;
	data?: Record<string, unknown>;
	remediation?: { category: string; shouldEdit: boolean; reason?: string };
};

function createContext(overrides: Partial<OrchestrationContext> = {}): OrchestrationContext {
	const defaultBuildOutcome = {
		workItemId: 'wi_1',
		taskId: 'task_1',
		workflowId: 'wf_1',
		submitted: true,
		triggerType: 'manual_or_testable',
		nodeSimulationPlan: [],
		needsUserInput: false,
		summary: 'Built',
	};
	const workflowTaskService = {
		reportBuildOutcome: vi.fn(),
		reportVerificationVerdict: vi.fn(),
		getBuildOutcome: vi.fn().mockResolvedValue(defaultBuildOutcome),
		getLatestBuildOutcomeForWorkflow: vi.fn().mockResolvedValue(defaultBuildOutcome),
		beginVerification: vi.fn(),
		getWorkflowLoopState: vi.fn(),
		updateBuildOutcome: vi.fn(),
		startVerification: vi.fn(),
		recordVerification: vi.fn(),
	};

	return {
		threadId: 'thread_1',
		runId: 'run_1',
		userId: 'user_1',
		orchestratorAgentId: 'agent_1',
		modelId: 'test-model',
		eventBus: {} as OrchestrationContext['eventBus'],
		logger: {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
		} as unknown as OrchestrationContext['logger'],
		abortSignal: new AbortController().signal,
		taskStorage: {} as OrchestrationContext['taskStorage'],
		workflowTaskService,
		domainContext: {
			userId: 'user_1',
			workflowService: {
				getAsWorkflowJSON: vi.fn().mockResolvedValue({ nodes: [] }),
				getWorkflowHead: vi
					.fn()
					.mockResolvedValue({ versionId: 'draft-v1', activeVersionId: null, updatedAt: 0 }),
			} as unknown as InstanceAiWorkflowService,
			executionService: {
				run: vi.fn().mockResolvedValue({
					executionId: 'exec_1',
					status: 'success',
				}),
			},
			credentialService: {} as never,
			nodeService: {} as never,
			dataTableService: {
				queryRows: vi.fn().mockResolvedValue({ count: 0, data: [] }),
				deleteRows: vi.fn().mockResolvedValue({ deletedCount: 0 }),
			} as unknown as InstanceAiDataTableService,
		},
		...overrides,
	} as OrchestrationContext;
}

describe('workflow_builder_verify_built_workflow tool — remediation guard', () => {
	it('routes mocked-credential verification failures to setup and records terminal verdict', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getBuildOutcome).mockResolvedValue({
			workItemId: 'wi_1',
			taskId: 'task_1',
			workflowId: 'wf_1',
			submitted: true,
			triggerType: 'manual_or_testable',
			nodeSimulationPlan: [],
			needsUserInput: false,
			mockedCredentialTypes: ['gmailOAuth2'],
			mockedNodeNames: ['Gmail'],
			summary: 'Built',
		});
		vi.mocked(context.domainContext!.executionService.run).mockResolvedValue({
			executionId: 'exec_1',
			status: 'error',
			error: 'Gmail credentials are mocked',
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.remediation).toMatchObject({
			category: 'needs_setup',
			shouldEdit: false,
			reason: 'mocked_credentials_or_placeholders',
		});
		expect(context.workflowTaskService!.reportVerificationVerdict).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: 'needs_user_input',
			}),
		);
		const reported = vi.mocked(context.workflowTaskService!.reportVerificationVerdict).mock
			.calls[0]?.[0] as { remediation?: { category?: string } };
		expect(reported.remediation).toMatchObject({ category: 'needs_setup' });
	});

	it('does not treat mocked credentials as setup when the execution error is code-fixable', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getBuildOutcome).mockResolvedValue({
			workItemId: 'wi_1',
			taskId: 'task_1',
			workflowId: 'wf_1',
			submitted: true,
			triggerType: 'manual_or_testable',
			nodeSimulationPlan: [],
			needsUserInput: false,
			mockedCredentialTypes: ['slackApi'],
			mockedNodeNames: ['Slack'],
			summary: 'Built',
		});
		vi.mocked(context.domainContext!.executionService.run).mockResolvedValue({
			executionId: 'exec_1',
			status: 'error',
			error: 'Code node failed: Cannot read properties of undefined',
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.remediation).toMatchObject({
			category: 'code_fixable',
			shouldEdit: true,
			reason: 'runtime_failure',
		});
		expect(context.workflowTaskService!.reportVerificationVerdict).not.toHaveBeenCalled();
	});

	it('does not treat unresolved placeholders as setup when the execution error is code-fixable', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getBuildOutcome).mockResolvedValue({
			workItemId: 'wi_1',
			taskId: 'task_1',
			workflowId: 'wf_1',
			submitted: true,
			triggerType: 'manual_or_testable',
			nodeSimulationPlan: [],
			needsUserInput: false,
			hasUnresolvedPlaceholders: true,
			summary: 'Built',
		});
		vi.mocked(context.domainContext!.executionService.run).mockResolvedValue({
			executionId: 'exec_1',
			status: 'error',
			error: 'Code node failed: Cannot read properties of undefined',
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.remediation).toMatchObject({
			category: 'code_fixable',
			shouldEdit: true,
			reason: 'runtime_failure',
		});
		expect(context.workflowTaskService!.reportVerificationVerdict).not.toHaveBeenCalled();
	});

	it('routes execution errors from reached placeholder values to setup', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getBuildOutcome).mockResolvedValue({
			workItemId: 'wi_1',
			taskId: 'task_1',
			workflowId: 'wf_1',
			submitted: true,
			triggerType: 'manual_or_testable',
			nodeSimulationPlan: [],
			needsUserInput: false,
			hasUnresolvedPlaceholders: true,
			summary: 'Built',
		});
		vi.mocked(context.domainContext!.executionService.run).mockResolvedValue({
			executionId: 'exec_1',
			status: 'error',
			error: 'Invalid value <__PLACEHOLDER_VALUE__Your email address__>',
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.remediation).toMatchObject({
			category: 'needs_setup',
			shouldEdit: false,
			reason: 'mocked_credentials_or_placeholders',
		});
		expect(context.workflowTaskService!.reportVerificationVerdict).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: 'needs_user_input',
			}),
		);
	});

	it('returns terminal remediation even when verdict persistence and telemetry fail', async () => {
		const trackTelemetry = vi.fn(() => {
			throw new Error('telemetry unavailable');
		});
		const context = createContext({ trackTelemetry });
		vi.mocked(context.workflowTaskService!.reportVerificationVerdict).mockRejectedValue(
			new Error('storage unavailable'),
		);
		vi.mocked(context.workflowTaskService!.getBuildOutcome).mockResolvedValue({
			workItemId: 'wi_1',
			taskId: 'task_1',
			workflowId: 'wf_1',
			submitted: true,
			triggerType: 'manual_or_testable',
			nodeSimulationPlan: [],
			needsUserInput: false,
			mockedCredentialTypes: ['gmailOAuth2'],
			mockedNodeNames: ['Gmail'],
			summary: 'Built',
		});
		vi.mocked(context.domainContext!.executionService.run).mockResolvedValue({
			executionId: 'exec_1',
			status: 'error',
			error: 'Gmail credentials are mocked',
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.success).toBe(false);
		expect(result.remediation).toMatchObject({
			category: 'needs_setup',
			shouldEdit: false,
			reason: 'mocked_credentials_or_placeholders',
		});
		expect(context.workflowTaskService!.reportVerificationVerdict).toHaveBeenCalled();
		expect(trackTelemetry).toHaveBeenCalled();
		expect(context.logger.warn).toHaveBeenCalledWith(
			'workflow_builder_verify_built_workflow: failed to persist terminal verdict',
			expect.objectContaining({ error: 'storage unavailable' }),
		);
		expect(context.logger.warn).toHaveBeenCalledWith(
			'workflow_builder_verify_built_workflow: failed to emit remediation telemetry',
			expect.objectContaining({ error: 'telemetry unavailable' }),
		);
	});

	it('does not execute or report another verdict when the persisted guard is terminal', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getWorkflowLoopState).mockResolvedValue({
			workItemId: 'wi_1',
			threadId: 'thread_1',
			runId: 'run_1',
			workflowId: 'wf_1',
			phase: 'blocked',
			status: 'blocked',
			source: 'create',
			rebuildAttempts: 0,
			lastRemediation: createRemediation({
				category: 'blocked',
				shouldEdit: false,
				reason: 'post_submit_budget_exhausted',
				guidance: 'Stop editing.',
			}),
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });
		const repeatedResult = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.success).toBe(false);
		expect(result.remediation).toMatchObject({ reason: 'post_submit_budget_exhausted' });
		expect(repeatedResult.success).toBe(false);
		expect(repeatedResult.remediation).toMatchObject({
			reason: 'post_submit_budget_exhausted',
		});
		expect(context.domainContext!.executionService.run).not.toHaveBeenCalled();
		expect(context.workflowTaskService!.reportVerificationVerdict).not.toHaveBeenCalled();
	});

	it('ignores terminal remediation from a previous run', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getWorkflowLoopState).mockResolvedValue({
			workItemId: 'wi_1',
			threadId: 'thread_1',
			runId: 'run_previous',
			workflowId: 'wf_1',
			phase: 'blocked',
			status: 'blocked',
			source: 'create',
			rebuildAttempts: 0,
			lastRemediation: createRemediation({
				category: 'needs_setup',
				shouldEdit: false,
				reason: 'mocked_credentials_or_placeholders',
				guidance: 'Route to setup.',
			}),
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.success).toBe(true);
		expect(context.domainContext!.executionService.run).toHaveBeenCalled();
	});

	it('still verifies the second allowed post-submit repair before blocking further edits', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getWorkflowLoopState).mockResolvedValue({
			workItemId: 'wi_1',
			threadId: 'thread_1',
			runId: 'run_1',
			workflowId: 'wf_1',
			phase: 'verifying',
			status: 'active',
			source: 'create',
			rebuildAttempts: 2,
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 2,
			lastRemediation: createRemediation({
				category: 'code_fixable',
				shouldEdit: true,
				reason: 'runtime_failure',
				guidance: 'Verify the latest repair.',
			}),
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.success).toBe(true);
		expect(context.domainContext!.executionService.run).toHaveBeenCalled();
		expect(context.workflowTaskService!.reportVerificationVerdict).not.toHaveBeenCalled();
	});

	it('blocks a failing verification after the second post-submit repair was already submitted', async () => {
		const context = createContext();
		vi.mocked(context.workflowTaskService!.getWorkflowLoopState).mockResolvedValue({
			workItemId: 'wi_1',
			threadId: 'thread_1',
			runId: 'run_1',
			workflowId: 'wf_1',
			phase: 'verifying',
			status: 'active',
			source: 'create',
			rebuildAttempts: 2,
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 2,
			lastRemediation: createRemediation({
				category: 'code_fixable',
				shouldEdit: true,
				reason: 'runtime_failure',
				guidance: 'Verify the latest repair.',
			}),
		});
		vi.mocked(context.domainContext!.executionService.run).mockResolvedValue({
			executionId: 'exec_1',
			status: 'error',
			error: 'Code node still fails',
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.success).toBe(false);
		expect(result.remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'post_submit_budget_exhausted',
			remainingSubmitFixes: 0,
		});
		expect(context.domainContext!.executionService.run).toHaveBeenCalled();
		expect(context.workflowTaskService!.reportVerificationVerdict).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: 'failed_terminal',
				failureSignature: 'post_submit_budget_exhausted',
			}),
		);
	});

	it('returns editable remediation for generic runtime failures without terminal reporting', async () => {
		const context = createContext();
		vi.mocked(context.domainContext!.executionService.run).mockResolvedValue({
			executionId: 'exec_1',
			status: 'error',
			error: 'Node parameter value is invalid',
		});
		const tool = createVerifyBuiltWorkflowTool(context);

		const result = await executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' });

		expect(result.remediation).toMatchObject({
			category: 'code_fixable',
			shouldEdit: true,
		});
		expect(context.workflowTaskService!.reportVerificationVerdict).not.toHaveBeenCalled();
	});
});

type ExecutionRunResult = {
	executionId?: string | null;
	status: 'success' | 'error' | 'waiting' | 'running' | 'unknown';
	data?: Record<string, unknown>;
	executedNodeNames?: string[];
	binaryOutputNodeNames?: string[];
	lastNodeExecuted?: string;
	nodeErrors?: Array<{ nodeName: string; message?: string }>;
	workflowVersionId?: string | null;
	error?: string;
};

interface VerifyToolContext {
	workflowTaskService: WorkflowTaskService;
	domainContext: {
		permissions?: Partial<Record<'runWorkflow', 'require_approval' | 'always_allow' | 'blocked'>>;
		executionService: {
			run: Mock<
				(
					...args: [
						string,
						Record<string, unknown> | undefined,
						{ timeout?: number; verificationPinData?: unknown },
					]
				) => Promise<ExecutionRunResult>
			>;
			getResolvedNodeParameters?: Mock<
				(executionId: string, nodeName: string) => Promise<ResolvedNodeParametersResult>
			>;
		};
		workflowService?: InstanceAiWorkflowService;
		dataTableService?: InstanceAiDataTableService;
		credentialService?: { list: Mock };
		domainAccessTracker?: DomainAccessTracker;
	};
	logger: { debug: Mock; info: Mock; warn: Mock; error: Mock };
}

function makeBuildOutcome(overrides: Partial<WorkflowBuildOutcome> = {}): WorkflowBuildOutcome {
	return {
		workItemId: 'wi-1',
		taskId: 'task-1',
		workflowId: 'wf-1',
		submitted: true,
		triggerType: 'manual_or_testable',
		nodeSimulationPlan: [],
		needsUserInput: false,
		summary: 'built ok',
		...overrides,
	};
}

function wrapExecutionOutput(value: unknown): string {
	return `<untrusted_data source="execution-output" label="node:test">\n${JSON.stringify(value, null, 2)}\n</untrusted_data>`;
}

function makeContext(
	outcome: WorkflowBuildOutcome | undefined,
	runResult: ExecutionRunResult,
	overrides: {
		workflowNodes?: Array<{
			name?: string;
			type: string;
			parameters?: Record<string, unknown>;
			credentials?: Record<string, unknown>;
		}>;
		workflowConnections?: Record<string, unknown>;
		tableRows?: Record<string, Array<Record<string, unknown>>>;
		availableCredentials?: Array<{ id: string; name: string; type: string }>;
		workflowHead?: { versionId: string; activeVersionId: string | null };
		/** Replayed parameter resolution per simulated node; nodes not listed make the replay throw. */
		resolvedParameters?: Record<string, ResolvedNodeParametersResult>;
	} = {},
) {
	const updateBuildOutcome = vi.fn(
		async (_workItemId: string, update: Partial<WorkflowBuildOutcome>) => {
			if (outcome) outcome = { ...outcome, ...update };
			await Promise.resolve();
		},
	);
	const coordinator = new WorkflowTaskCoordinator('thread-1', {
		updateBuildOutcome: async (_threadId, workItemId, update) => {
			if (!outcome) throw new Error('Missing outcome');
			await updateBuildOutcome(workItemId, update(outcome));
		},
	} as WorkflowLoopStorage);

	const run = vi.fn(
		async (
			_workflowId: string,
			_inputData: Record<string, unknown> | undefined,
			_options: { timeout?: number; verificationPinData?: unknown },
		): Promise<ExecutionRunResult> => {
			await Promise.resolve();
			return runResult;
		},
	);

	type QueryRowsResult = { count: number; data: Array<Record<string, unknown>> };
	const queryRows = vi.fn(
		async (
			dataTableId: string,
			opts?: { limit?: number; offset?: number },
		): Promise<QueryRowsResult> => {
			const rows = overrides.tableRows?.[dataTableId] ?? [];
			const limit = opts?.limit ?? Number.MAX_SAFE_INTEGER;
			const offset = opts?.offset ?? 0;
			await Promise.resolve();
			return { count: rows.length, data: rows.slice(offset, offset + limit) };
		},
	);
	type DeleteRowsFilter = {
		type: 'and' | 'or';
		filters: Array<{
			columnName: string;
			condition: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'like';
			value: string | number | boolean | null;
		}>;
	};
	const deleteRows = vi.fn(async (_dataTableId: string, _filter: DeleteRowsFilter) => {
		await Promise.resolve();
		return { deletedCount: 0, dataTableId: '', tableName: '', projectId: '' };
	});

	const workflowService = {
		getAsWorkflowJSON: vi.fn(async () => {
			await Promise.resolve();
			return {
				nodes:
					overrides.workflowNodes ??
					outcome?.triggerNodes?.map(({ nodeName, nodeType }) => ({
						name: nodeName,
						type: nodeType,
					})) ??
					[],
				connections: overrides.workflowConnections ?? {},
				settings: { executionOrder: 'v1' },
			};
		}),
		getWorkflowHead: vi.fn().mockResolvedValue({
			versionId: overrides.workflowHead?.versionId ?? 'draft-v1',
			activeVersionId: overrides.workflowHead?.activeVersionId ?? null,
			updatedAt: 0,
		}),
	} as unknown as InstanceAiWorkflowService;

	const credentialService = {
		list: vi.fn(async () => {
			await Promise.resolve();
			return overrides.availableCredentials ?? [];
		}),
	};

	const dataTableService = {
		queryRows,
		deleteRows,
	} as unknown as InstanceAiDataTableService;

	const logger = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};

	const getResolvedNodeParameters = vi.fn(async (_executionId: string, nodeName: string) => {
		await Promise.resolve();
		const replayed = overrides.resolvedParameters?.[nodeName];
		if (!replayed) throw new Error(`no run data for ${nodeName}`);
		return replayed;
	});

	const ctx: VerifyToolContext = {
		workflowTaskService: {
			reportBuildOutcome: vi.fn(),
			reportVerificationVerdict: vi.fn(),
			getBuildOutcome: vi.fn(async () => {
				await Promise.resolve();
				return outcome;
			}),
			getLatestBuildOutcomeForWorkflow: vi.fn(async () => {
				await Promise.resolve();
				return outcome;
			}),
			beginVerification: vi.fn(),
			getWorkflowLoopState: vi.fn(),
			updateBuildOutcome,
			startVerification: vi.fn(coordinator.startVerification.bind(coordinator)),
			recordVerification: vi.fn(coordinator.recordVerification.bind(coordinator)),
		} as unknown as WorkflowTaskService,
		domainContext: {
			executionService: { run, getResolvedNodeParameters },
			workflowService,
			dataTableService,
			credentialService,
		},
		logger,
	};
	return { ctx, updateBuildOutcome, queryRows, deleteRows, getOutcome: () => outcome! };
}

async function runTool(
	ctx: VerifyToolContext,
	input: {
		workItemId?: string;
		workflowId: string;
		inputData?: Record<string, unknown>;
		includeData?: boolean;
		maxDataChars?: number;
		fixtureOverrides?: Record<string, Array<Record<string, unknown>>>;
		triggerNodeName?: string;
	},
) {
	const tool = createVerifyBuiltWorkflowTool(ctx as unknown as OrchestrationContext);
	return await executeTool<VerifyBuiltWorkflowOutput>(tool, input);
}

describe('workflow_builder_verify_built_workflow tool', () => {
	it('finalizes verification when cancellation arrives after it starts', async () => {
		const controller = new AbortController();
		const ctx = createContext({ abortSignal: controller.signal });
		vi.mocked(ctx.workflowTaskService!.startVerification).mockImplementationOnce(async () => {
			controller.abort(new Error('Verification canceled.'));
			return undefined;
		});
		const tool = createVerifyBuiltWorkflowTool(ctx);

		await expect(executeTool(tool, { workItemId: 'wi_1', workflowId: 'wf_1' })).rejects.toThrow(
			'Verification canceled.',
		);
		expect(ctx.domainContext?.executionService.run).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService!.updateBuildOutcome).toHaveBeenCalledWith('wi_1', {
			verification: expect.objectContaining({ status: 'error', success: false, attempted: true }),
		});
	});

	it('persists a success verification record onto the build outcome', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-1',
			status: 'success',
			data: { 'Form Trigger': {}, 'Insert Row': {} },
		});

		const result = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			inputData: { name: 'Alice' },
		});

		expect(result.success).toBe(true);
		expect(updateBuildOutcome).toHaveBeenCalledTimes(2);
		const call = updateBuildOutcome.mock.calls.at(-1)!;
		expect(call).toBeDefined();
		const update = call[1];
		expect(update.verification).toMatchObject({
			attempted: true,
			success: true,
			executionId: 'exec-1',
			status: 'success',
		});
		expect(update.verification?.evidence?.nodesExecuted).toEqual(['Form Trigger', 'Insert Row']);
		expect(typeof update.verification?.verifiedAt).toBe('string');
		expect(emitWorkflowVerificationMetric).toHaveBeenCalledWith(
			undefined,
			expect.objectContaining({
				source: 'verify',
				workflowId: 'wf-1',
				workItemId: 'wi-1',
				executionId: 'exec-1',
				claim: expect.objectContaining({ level: expect.any(String) }),
			}),
		);
	});

	it('increments the verify attempt count on the build outcome each run', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome({ verifyAttempts: 2 }), {
			executionId: 'exec-count',
			status: 'success',
			data: { 'Manual Trigger': [{ ok: true }] },
		});

		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(updateBuildOutcome.mock.calls.at(-1)![1].verifyAttempts).toBe(3);
	});

	it('blocks verification once the verify attempt budget is exhausted', async () => {
		const { ctx, updateBuildOutcome } = makeContext(
			makeBuildOutcome({ verifyAttempts: MAX_VERIFY_ATTEMPTS }),
			{ executionId: 'exec-exhausted', status: 'success', data: {} },
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'verify_budget_exhausted',
		});
		expect(result.error).toContain('run_workflow');
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(updateBuildOutcome).not.toHaveBeenCalled();
	});

	it('returns compact verification evidence by default without full execution data', async () => {
		const largeRows = [{ json: { id: 1, body: 'x'.repeat(2000) } }];
		const { ctx } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-compact',
			status: 'success',
			data: {
				'Webhook Trigger': [{ json: { body: { event: 'signup' } } }],
				'Create Lead': largeRows,
			},
		});

		const result = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			maxDataChars: 40,
		});

		expect(result.success).toBe(true);
		expect(result.executionId).toBe('exec-compact');
		expect(result.nodesExecuted).toEqual(['Webhook Trigger', 'Create Lead']);
		expect(result.data).toBeUndefined();
		expect(result.nodePreviews).toEqual([
			expect.objectContaining({
				nodeName: 'Webhook Trigger',
				itemCount: 1,
			}),
			expect.objectContaining({
				nodeName: 'Create Lead',
				itemCount: 1,
				truncated: true,
			}),
		]);
		expect(result.nodePreviews?.[1].preview.length).toBeLessThanOrEqual(43);
	});

	it('flags a real node that returns only empty items', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-empty',
				status: 'success',
				data: {
					Trigger: wrapExecutionOutput([{}]),
					'Tag Record': wrapExecutionOutput([{}]),
				},
			},
			{
				workflowConnections: {
					Trigger: { main: [[{ node: 'Tag Record', type: 'main', index: 0 }]] },
				},
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.emptyOutputNote).toContain('Node(s) Tag Record returned only empty items');
	});

	it('does not flag a node that outputs a file', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-file',
				status: 'success',
				data: {
					Trigger: wrapExecutionOutput([{}]),
					'Convert to File': wrapExecutionOutput([{}]),
				},
				binaryOutputNodeNames: ['Convert to File'],
			},
			{
				workflowConnections: {
					Trigger: { main: [[{ node: 'Convert to File', type: 'main', index: 0 }]] },
				},
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.emptyOutputNote).toBeUndefined();
	});

	it('returns full execution data when includeData is true', async () => {
		const data = {
			'Manual Trigger': [{ json: { ok: true } }],
			'Set Fields': [{ json: { name: 'Alice' } }],
		};
		const { ctx } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-full',
			status: 'success',
			data,
		});

		const result = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			includeData: true,
		});

		expect(result.success).toBe(true);
		expect(result.data).toStrictEqual(data);
		expect(result.nodesExecuted).toEqual(['Manual Trigger', 'Set Fields']);
		expect(result.nodePreviews).toHaveLength(2);
	});

	it('persists a failure verification record with failureSignature', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-2',
			status: 'error',
			error: 'Node "Insert Row" crashed',
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(updateBuildOutcome).toHaveBeenCalledTimes(2);
		const call = updateBuildOutcome.mock.calls.at(-1)!;
		expect(call).toBeDefined();
		const update = call[1];
		expect(update.verification).toMatchObject({
			attempted: true,
			success: false,
			status: 'error',
			failureSignature: 'Node "Insert Row" crashed',
			evidence: { errorMessage: 'Node "Insert Row" crashed' },
		});
	});

	it('returns an error result when no build outcome exists', async () => {
		const { ctx, updateBuildOutcome } = makeContext(undefined, {
			status: 'success',
		});

		const result = await runTool(ctx, { workItemId: 'wi-missing', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.error).toMatch(/No build outcome found/);
		expect(updateBuildOutcome).not.toHaveBeenCalled();
	});

	it('resolves the latest build outcome by workflow ID when work item ID is omitted', async () => {
		const { ctx, updateBuildOutcome } = makeContext(
			makeBuildOutcome({ workItemId: 'wi-latest', workflowId: 'wf-1' }),
			{
				executionId: 'exec-latest',
				status: 'success',
				data: { 'Manual Trigger': [{ ok: true }] },
			},
		);

		const result = await runTool(ctx, { workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.resolvedWorkItemId).toBe('wi-latest');
		expect(ctx.workflowTaskService.getBuildOutcome).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.getLatestBuildOutcomeForWorkflow).toHaveBeenCalledWith('wf-1');
		expect(updateBuildOutcome.mock.calls.at(-1)![0]).toBe('wi-latest');
	});

	it('falls back to the workflow build outcome when the supplied work item ID is stale', async () => {
		const { ctx, updateBuildOutcome } = makeContext(
			makeBuildOutcome({ workItemId: 'wi-latest', workflowId: 'wf-1' }),
			{
				executionId: 'exec-fallback',
				status: 'success',
				data: { 'Manual Trigger': [{ ok: true }] },
			},
		);
		vi.mocked(ctx.workflowTaskService.getBuildOutcome).mockResolvedValueOnce(undefined);

		const result = await runTool(ctx, { workItemId: 'wi-guessed', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.resolvedWorkItemId).toBe('wi-latest');
		expect(ctx.workflowTaskService.getLatestBuildOutcomeForWorkflow).toHaveBeenCalledWith('wf-1');
		expect(updateBuildOutcome.mock.calls.at(-1)![0]).toBe('wi-latest');
	});

	it('rejects verification when the requested workflow does not match the build outcome', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome({ workflowId: 'wf-2' }), {
			executionId: 'exec-mismatch',
			status: 'success',
			data: { 'Manual Trigger': [{ json: { ok: true } }] },
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.error).toContain('belongs to workflow wf-2');
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(updateBuildOutcome).not.toHaveBeenCalled();
	});

	it('rejects verification when the build outcome has no workflow ID', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome({ workflowId: undefined }), {
			executionId: 'exec-missing-workflow',
			status: 'success',
			data: { 'Manual Trigger': [{ json: { ok: true } }] },
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.error).toContain('does not include a workflow ID');
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(updateBuildOutcome).not.toHaveBeenCalled();
	});

	it('does not execute when the attempt cannot be saved', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-3',
			status: 'success',
		});
		updateBuildOutcome.mockRejectedValueOnce(new Error('storage unavailable'));

		await expect(runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' })).rejects.toThrow(
			'storage unavailable',
		);
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
	});

	it('counts wrapped execution output items in previews and persisted evidence', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-wrapped',
			status: 'success',
			data: {
				'Set Rows': wrapExecutionOutput([{ id: 1 }, { id: 2 }]),
				'Large Export': wrapExecutionOutput({
					totalItems: 5,
					truncated: true,
					items: [{ id: 3 }],
				}),
				'Large Transform': wrapExecutionOutput({
					_itemCount: 7,
					_truncated: true,
					_firstItemPreview: { id: 4 },
				}),
			},
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.nodePreviews).toEqual([
			expect.objectContaining({ nodeName: 'Set Rows', itemCount: 2 }),
			expect.objectContaining({ nodeName: 'Large Export', itemCount: 5 }),
			expect.objectContaining({ nodeName: 'Large Transform', itemCount: 7 }),
		]);
		expect(
			updateBuildOutcome.mock.calls.at(-1)![1].verification?.evidence?.producedOutputRows,
		).toBe(14);
	});

	it('reports per-output counts for a multi-output node', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-outputs',
			status: 'success',
			data: {
				Filter: wrapExecutionOutput({
					outputs: [
						{ index: 0, name: 'Kept', items: [{ id: 1 }] },
						{ index: 1, name: 'Discarded', items: [{ id: 2 }, { id: 3 }] },
					],
					totalItems: 3,
				}),
			},
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.nodePreviews).toEqual([
			expect.objectContaining({
				nodeName: 'Filter',
				itemCount: 3,
				outputs: [
					{ index: 0, name: 'Kept', itemCount: 1 },
					{ index: 1, name: 'Discarded', itemCount: 2 },
				],
			}),
		]);
		expect(
			updateBuildOutcome.mock.calls.at(-1)![1].verification?.evidence?.producedOutputRows,
		).toBe(3);
	});

	it('treats a waiting status with output as a successful run (e.g. Form Trigger response page)', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-form-1',
			status: 'waiting',
			data: {
				'Lead Form': {},
				'Insert Lead': {},
				'Confirmation Page': {},
			},
		});

		const result = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			inputData: { name: 'Alice', email: 'a@b.c' },
		});

		expect(result.success).toBe(true);
		expect(result.status).toBe('waiting');
		expect(updateBuildOutcome).toHaveBeenCalledTimes(2);
		const update = updateBuildOutcome.mock.calls.at(-1)![1];
		expect(update.verification).toMatchObject({
			attempted: true,
			success: true,
			status: 'waiting',
		});
	});

	it('treats a waiting status with no output as failure', async () => {
		const { ctx } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-form-2',
			status: 'waiting',
			data: {},
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
	});

	it('treats waiting as a failure when the build has a simulation plan (unsimulated user-action node)', async () => {
		// With a plan, every legitimate pause should have been pinned — a
		// `waiting` result means a user-action node slipped past classification
		// and everything downstream went unverified.
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [
					{
						nodeName: 'Send Slack',
						verdict: 'simulate',
						reason: 'Sends a message',
						confidence: 'high',
						source: 'deterministic',
					},
				],
			}),
			{
				executionId: 'exec-waiting-plan',
				status: 'waiting',
				data: { 'Community Pause': [{ ok: true }] },
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.remediation).toMatchObject({
			category: 'needs_setup',
			shouldEdit: false,
			reason: 'unsimulated_user_action_node',
		});
	});

	it('never reads or deletes data-table rows, even when the workflow contains insert nodes', async () => {
		// Destructive nodes are simulated via the node simulation plan; the verify
		// tool itself must not touch data tables (the old snapshot/cleanup
		// machinery is gone — deleting rows based on node output is never safe
		// when outputs can be fabricated fixtures).
		const { ctx, deleteRows, queryRows } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-4',
				status: 'success',
				data: {
					'Insert Lead': [{ id: 3, name: 'Test', email: 'test@example.com' }],
				},
			},
			{
				workflowNodes: [
					{
						name: 'Insert Lead',
						type: 'n8n-nodes-base.dataTable',
						parameters: { operation: 'insert', dataTableId: 'tbl-leads' },
					},
				],
				tableRows: { 'tbl-leads': [{ id: 1 }, { id: 2 }] },
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(queryRows).not.toHaveBeenCalled();
		expect(deleteRows).not.toHaveBeenCalled();
	});
});

describe('workflow_builder_verify_built_workflow tool — node simulation plan', () => {
	const simulateVerdict = (nodeName: string, reason = 'Sends a message') => ({
		nodeName,
		verdict: 'simulate' as const,
		reason,
		confidence: 'high' as const,
		source: 'deterministic' as const,
	});
	const executeVerdict = (nodeName: string) => ({
		nodeName,
		verdict: 'execute' as const,
		reason: 'Reads data',
		confidence: 'high' as const,
		source: 'deterministic' as const,
	});

	it('pins unwrapped fixture items for simulated nodes, merged over legacy credential markers', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome({
				verificationPinData: { Gmail: [{ _mockedCredential: 'gmailOAuth2' }] },
				nodeSimulationPlan: [simulateVerdict('Send Slack'), executeVerdict('Get Rows')],
				simulationFixtures: { 'Send Slack': [{ ok: true, ts: '1718000000.1' }] },
			}),
			{ executionId: 'exec-sim', status: 'success', data: {} },
		);

		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run).toHaveBeenCalledTimes(1);
		// Fixture items are passed unwrapped — the adapter wraps each in {json}.
		expect(run.mock.calls[0][2]).toMatchObject({
			verificationPinData: {
				Gmail: [{ _mockedCredential: 'gmailOAuth2' }],
				'Send Slack': [{ ok: true, ts: '1718000000.1' }],
			},
		});
	});

	it('pins an empty item for simulate-verdict nodes that have no fixture', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [simulateVerdict('Send Slack')],
			}),
			{ executionId: 'exec-sim', status: 'success', data: {} },
		);

		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({
			verificationPinData: { 'Send Slack': [{}] },
		});
	});

	it('passes source-declared read-node fixtures through verification pin data', async () => {
		const reason = 'Source declares verification output for this node';
		const weatherOutput = [{ daily: { precipitation_sum: [6.4] } }];
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [simulateVerdict('Get Berlin Weather', reason)],
				simulationFixtures: { 'Get Berlin Weather': weatherOutput },
			}),
			{ executionId: 'exec-sim', status: 'success', data: {} },
		);

		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({
			verificationPinData: { 'Get Berlin Weather': weatherOutput },
		});
	});

	it('applies fixture overrides to simulated nodes for alternate verification scenarios', async () => {
		const reason = 'Source declares verification output for this node';
		const rainyOutput = [{ weather: [{ main: 'Rain' }] }];
		const clearOutput = [{ weather: [{ main: 'Clear' }] }];
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [simulateVerdict('Get Berlin Forecast', reason)],
				simulationFixtures: { 'Get Berlin Forecast': rainyOutput },
			}),
			{ executionId: 'exec-clear', status: 'success', data: {} },
		);

		const result = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			fixtureOverrides: { 'Get Berlin Forecast': clearOutput },
		});

		expect(result.success).toBe(true);
		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({
			verificationPinData: { 'Get Berlin Forecast': clearOutput },
		});
	});

	it('rejects fixture overrides for nodes that are not simulated', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [executeVerdict('Transform Rows')],
			}),
			{ executionId: 'exec-invalid-override', status: 'success', data: {} },
		);

		const result = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			fixtureOverrides: { 'Transform Rows': [{ value: 1 }] },
		});

		expect(result.success).toBe(false);
		expect(result.resolvedWorkItemId).toBe('wi-1');
		expect(result.remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'invalid_fixture_override',
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
	});

	it('does not pin execute-verdict nodes', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [executeVerdict('Get Rows')],
			}),
			{ executionId: 'exec-sim', status: 'success', data: {} },
		);

		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({ verificationPinData: undefined });
	});

	it('marks simulated nodes in previews and reports them with reasons', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [simulateVerdict('Send Slack', 'Sends a message to a Slack channel')],
				simulationFixtures: { 'Send Slack': [{ ok: true }] },
			}),
			{
				executionId: 'exec-sim',
				status: 'success',
				data: {
					'Send Slack': [{ ok: true }],
					Transform: [{ value: 1 }],
				},
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		const previews = result.nodePreviews ?? [];
		expect(previews.find((p) => p.nodeName === 'Send Slack')).toMatchObject({ simulated: true });
		expect(previews.find((p) => p.nodeName === 'Transform')?.simulated).toBeUndefined();
		expect(result.simulatedNodes).toEqual([
			{ nodeName: 'Send Slack', reason: 'Sends a message to a Slack channel' },
		]);
		expect(result.simulationNote).toContain('Send Slack');
		expect(result.simulationNote).toContain('with fixture output');
	});

	it('surfaces parameters of reached simulated nodes that resolved to empty or threw', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [
					simulateVerdict('Send Slack', 'Sends a message to a Slack channel'),
					simulateVerdict('Send SMS', 'Sends an SMS'),
				],
				simulationFixtures: { 'Send Slack': [{ ok: true }], 'Send SMS': [{ sid: 'SM1' }] },
			}),
			{
				executionId: 'exec-sim',
				status: 'success',
				data: {
					Webhook: [{ headers: {}, query: {}, body: { CallStatus: 'no-answer' } }],
					'Send Slack': [{ ok: true }],
				},
			},
			{
				resolvedParameters: {
					'Send Slack': {
						nodeName: 'Send Slack',
						runIndex: 0,
						itemIndex: 0,
						parameters: { text: '={{ $json.query.caller }}' },
						resolved: '{"text":""}',
						failedExpressions: [
							{ path: 'channel', raw: '={{ $json.body.ch.id }}', error: 'Cannot read id' },
						],
						emptyResolutions: [
							{ path: 'text', raw: '={{ $json.query.caller }}', resolved: undefined },
						],
					},
				},
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		// Only nodes the run reached are replayed; Send SMS never executed.
		expect(ctx.domainContext.executionService.getResolvedNodeParameters).toHaveBeenCalledTimes(1);
		expect(ctx.domainContext.executionService.getResolvedNodeParameters).toHaveBeenCalledWith(
			'exec-sim',
			'Send Slack',
		);
		expect(result.resolvedParameterWarnings).toEqual([
			{
				nodeName: 'Send Slack',
				executionId: 'exec-sim',
				path: 'channel',
				raw: '={{ $json.body.ch.id }}',
				issue: 'failed',
				detail: 'Cannot read id',
			},
			{
				nodeName: 'Send Slack',
				executionId: 'exec-sim',
				path: 'text',
				raw: '={{ $json.query.caller }}',
				issue: 'empty',
			},
		]);
		expect(result.simulationNote).toContain('with fixture output');
		expect(result.simulationNote).toContain('Send Slack: `channel`');
		expect(result.simulationNote).toContain('`text` (={{ $json.query.caller }}) resolved to empty');
	});

	it('keeps the verification result when the parameter replay fails', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [simulateVerdict('Send Slack', 'Sends a message to a Slack channel')],
				simulationFixtures: { 'Send Slack': [{ ok: true }] },
			}),
			{ executionId: 'exec-sim', status: 'success', data: { 'Send Slack': [{ ok: true }] } },
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.resolvedParameterWarnings).toBeUndefined();
		expect(result.skippedParameterChecks).toEqual([
			{ nodeName: 'Send Slack', executionId: 'exec-sim', reason: 'replay-failed' },
		]);
		expect(result.skippedParameterCheckCount).toBe(1);
		expect(result.simulationNote).toContain('with fixture output');
		expect(result.simulationNote).toContain('Parameter check skipped');
		expect(result.simulationNote).toContain('unchecked dynamic fields');
		expect(ctx.logger.debug).toHaveBeenCalledWith(
			'Resolved-parameter check skipped for simulated node',
			expect.objectContaining({ nodeName: 'Send Slack' }),
		);
	});

	it('fails closed when the build outcome has no simulation plan at all', async () => {
		// An undefined plan means the outcome predates classification or
		// classification failed — nothing shields destructive nodes in that run.
		const { ctx, updateBuildOutcome } = makeContext(
			makeBuildOutcome({ nodeSimulationPlan: undefined }),
			{
				executionId: 'exec-no-plan',
				status: 'success',
				data: { 'Send Slack': [{ ok: true }] },
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.error).toContain('no simulation plan');
		expect(result.remediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'missing_simulation_plan',
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(updateBuildOutcome.mock.calls.at(-1)![1].verification).toMatchObject({
			attempted: true,
			success: false,
			status: 'unknown',
			failureSignature: 'missing_simulation_plan',
		});
		expect(ctx.workflowTaskService.reportVerificationVerdict).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: 'failed_terminal',
				failureSignature: 'missing_simulation_plan',
			}),
		);
		expect(ctx.logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('preflight blocked verification'),
			expect.objectContaining({ workItemId: 'wi-1' }),
		);
	});

	it.each([
		{ path: 'standard run', scripted: false },
		{ path: 'scripted gate run', scripted: true },
	])('does not execute the $path when an admin blocks running workflows', async ({ scripted }) => {
		const { ctx, updateBuildOutcome } = makeContext(
			makeBuildOutcome(
				scripted
					? {
							nodeSimulationPlan: [
								{
									nodeName: 'Gate',
									verdict: 'simulate',
									reason: 'Waits for approval',
									confidence: 'high',
									source: 'deterministic',
									haltBranch: true,
								},
							],
							waitGateScripts: [
								{
									nodeName: 'Gate',
									cutEdge: { source: 'Revise', target: 'Format' },
									decisions: [{ label: 'approve', items: [{ approved: true }] }],
								},
							],
						}
					: {},
			),
			{ executionId: 'exec-blocked', status: 'success', data: {} },
		);
		ctx.domainContext.permissions = { runWorkflow: 'blocked' };

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result).toMatchObject({
			success: false,
			remediation: { category: 'blocked', shouldEdit: false, reason: 'permission_blocked' },
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.startVerification).not.toHaveBeenCalled();
		expect(updateBuildOutcome.mock.calls.at(-1)![1].verification).toMatchObject({
			attempted: true,
			success: false,
			failureSignature: 'permission_blocked',
		});
		expect(ctx.workflowTaskService.reportVerificationVerdict).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: 'failed_terminal',
				failureSignature: 'permission_blocked',
			}),
		);
	});

	it('does not warn when the plan is empty (classified, nothing to simulate)', async () => {
		const { ctx } = makeContext(makeBuildOutcome({ nodeSimulationPlan: [] }), {
			executionId: 'exec-empty-plan',
			status: 'success',
			data: { Transform: [{ value: 1 }] },
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.simulationNote).toBeUndefined();
		expect(ctx.logger.warn).not.toHaveBeenCalled();
	});

	it('downgrades workflow success when an executed AI tool errored', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeBuildOutcome({ nodeSimulationPlan: [] }), {
			executionId: 'exec-ai-tool-error',
			status: 'success',
			data: {
				'API Request': [{ body: { city: 'Lisbon' } }],
				'Destination Analyst': [{ output: '{"city":"Lisbon"}' }],
				'Return Brief': [{ output: '{"city":"Lisbon"}' }],
			},
			executedNodeNames: [
				'API Request',
				'GPT Model',
				'geocode_city',
				'Destination Analyst',
				'Return Brief',
			],
			nodeErrors: [
				{
					nodeName: 'geocode_city',
					message:
						'The node "@n8n/n8n-nodes-langchain.toolCalculator" has a "supplyData" method but no "execute" method.',
				},
			],
			lastNodeExecuted: 'Return Brief',
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.nodeErrors).toHaveLength(1);
		expect(result.nodeErrors?.[0]?.nodeName).toBe('geocode_city');
		expect(result.nodeErrors?.[0]?.message).toContain('supplyData');
		expect(result.error).toContain('geocode_city');
		const verification = updateBuildOutcome.mock.calls.at(-1)![1].verification;
		expect(verification?.success).toBe(false);
		expect(verification?.status).toBe('success');
		expect(verification?.failureSignature).toContain('geocode_city');
		expect(verification?.evidence?.nodeErrors).toHaveLength(1);
		expect(verification?.evidence?.nodeErrors?.[0]?.nodeName).toBe('geocode_city');
		expect(verification?.evidence?.nodeErrors?.[0]?.message).toContain('supplyData');
		expect(verification?.evidence?.errorMessage).toContain('geocode_city');
	});

	it('keeps needs_setup routing when a waiting execution also has node errors', async () => {
		const { ctx } = makeContext(makeBuildOutcome({ nodeSimulationPlan: [] }), {
			executionId: 'exec-waiting-node-error',
			status: 'waiting',
			data: {},
			executedNodeNames: ['Lookup', 'Community Pause'],
			nodeErrors: [{ nodeName: 'Lookup', message: 'lookup failed' }],
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.remediation).toMatchObject({
			category: 'needs_setup',
			shouldEdit: false,
			reason: 'execution_waiting',
		});
	});

	it('reports planned simulations the execution never reached as unverified (empty-read dead-end)', async () => {
		// Reproduces the order-fulfillment scenario: a data-table lookup on an
		// empty table returns zero items mid-chain, so everything downstream —
		// including all planned simulations — never runs. The run is still a
		// legitimate `success`, but the tool must not claim those nodes were
		// simulated, and must surface the coverage gap.
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [
					executeVerdict('Look Up Order'),
					simulateVerdict('Wait 2 Hours', 'Pauses the workflow'),
					simulateVerdict('Send Follow-up Email', 'Sends an email'),
					simulateVerdict('Mark Order Fulfilled', 'Updates a row'),
				],
				simulationFixtures: {
					'Wait 2 Hours': [{}],
					'Send Follow-up Email': [{ id: 'msg-1' }],
					'Mark Order Fulfilled': [{ id: 1 }],
				},
			}),
			{
				executionId: 'exec-dead-end',
				status: 'success',
				data: {
					'Order Received': [{ body: { orderId: 'ORD-1001' } }],
					'Wait 10s': [{ body: { orderId: 'ORD-1001' } }],
				},
				// The lookup ran but produced zero items — present here, absent from data.
				executedNodeNames: ['Order Received', 'Wait 10s', 'Look Up Order'],
				lastNodeExecuted: 'Look Up Order',
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		// The lookup ran (zero output) — it counts as executed, not unreached.
		expect(result.nodesExecuted).toContain('Look Up Order');
		expect(result.lastNodeExecuted).toBe('Look Up Order');
		// None of the planned simulations actually happened.
		expect(result.simulatedNodes).toBeUndefined();
		expect(result.simulationNote).toBeUndefined();
		expect(result.nodesNotReached).toEqual([
			'Wait 2 Hours',
			'Send Follow-up Email',
			'Mark Order Fulfilled',
		]);
		expect(result.coverageNote).toContain('UNVERIFIED');
		expect(result.coverageNote).toContain('Look Up Order');
		expect(result.coverageNote).toContain('Agent tool calls');
		expect(result.coverageNote).toContain('If a live lookup or query returned no matching records');
		expect(result.coverageNote).toContain(
			'seed matching test data only when the user has authorized that write',
		);
	});

	it('reports incomplete coverage without assuming why a collection stopped', async () => {
		// INS-662: HTTP split a top-level array into N items, a Code node read $input.first() and emitted zero, downstream was skipped.
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [
					executeVerdict('Get Top Stories'),
					simulateVerdict('Post to Slack', 'Sends a message'),
				],
				simulationFixtures: { 'Post to Slack': [{ ok: true }] },
			}),
			{
				executionId: 'exec-collapse',
				status: 'success',
				data: {
					// HTTP Request split a bare array of IDs into three items.
					'Get Top Stories': [{ json: 12345 }, { json: 12346 }, { json: 12347 }],
				},
				// The Code node ran but read $input.first(), so it emitted zero items.
				executedNodeNames: ['Get Top Stories', 'Get Top N IDs'],
				lastNodeExecuted: 'Get Top N IDs',
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.nodesNotReached).toEqual(['Post to Slack']);
		expect(result.coverageNote).toContain('input items');
		expect(result.coverageNote).toContain('If a Code node dropped a collection');
		expect(result.coverageNote).toContain('$input.first().json');
		expect(result.coverageNote).toContain('$input.all().map(i => i.json)');
		expect(result.coverageNote).toContain('Do not report unreached nodes as verified');
	});

	it('persists unreached nodes in the verification evidence', async () => {
		const { ctx, updateBuildOutcome } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [simulateVerdict('Send Slack')],
			}),
			{
				executionId: 'exec-evidence',
				status: 'success',
				data: { Trigger: [{ ok: true }] },
				executedNodeNames: ['Trigger'],
				lastNodeExecuted: 'Trigger',
			},
		);

		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(
			updateBuildOutcome.mock.calls.at(-1)![1].verification?.evidence?.nodesNotReached,
		).toEqual(['Send Slack']);
	});

	it('never deletes rows whose IDs come from fabricated fixture output', async () => {
		const { ctx, deleteRows } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [simulateVerdict('Insert Lead', 'Inserts a row')],
				// Fabricated fixture ID that collides with a real row — must never
				// reach a delete call.
				simulationFixtures: { 'Insert Lead': [{ id: 3 }] },
			}),
			{
				executionId: 'exec-sim',
				status: 'success',
				data: { 'Insert Lead': [{ id: 3 }] },
			},
			{
				workflowNodes: [
					{
						name: 'Insert Lead',
						type: 'n8n-nodes-base.dataTable',
						parameters: { operation: 'insert', dataTableId: 'tbl-leads' },
					},
				],
				tableRows: { 'tbl-leads': [{ id: 1 }, { id: 2 }, { id: 3 }] },
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(deleteRows).not.toHaveBeenCalled();
	});
});

describe('workflow_builder_verify_built_workflow tool — stale mocked-credential plan', () => {
	const mockedCredentialVerdict = {
		nodeName: 'Notion',
		verdict: 'simulate' as const,
		reason: 'Credentials are not configured for this node',
		confidence: 'high' as const,
		source: 'deterministic' as const,
	};
	const staleOutcome = () =>
		makeBuildOutcome({
			mockedNodeNames: ['Notion'],
			mockedCredentialTypes: ['notionApi'],
			mockedCredentialsByNode: { Notion: ['notionApi'] },
			nodeSimulationPlan: [mockedCredentialVerdict],
			simulationFixtures: { Notion: [{ page: 'mock' }] },
		});
	const notionConnections = {
		Trigger: { main: [[{ node: 'Notion', type: 'main', index: 0 }]] },
	};

	it('executes a node for real once its mocked credential was assigned after the build', async () => {
		const { ctx, updateBuildOutcome } = makeContext(
			staleOutcome(),
			{ executionId: 'exec-1', status: 'success', data: {} },
			{
				workflowNodes: [
					{
						name: 'Notion',
						type: 'n8n-nodes-base.notion',
						parameters: { operation: 'get' },
						credentials: { notionApi: { id: 'cred-1', name: 'Notion' } },
					},
				],
				workflowConnections: notionConnections,
				availableCredentials: [{ id: 'cred-1', name: 'Notion', type: 'notionApi' }],
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.simulatedNodes).toBeUndefined();
		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({ verificationPinData: undefined });
		expect(updateBuildOutcome).toHaveBeenCalledWith(
			'wi-1',
			expect.objectContaining({
				mockedNodeNames: undefined,
				mockedCredentialTypes: undefined,
				mockedCredentialsByNode: undefined,
				nodeSimulationPlan: [expect.objectContaining({ nodeName: 'Notion', verdict: 'execute' })],
				simulationFixtures: undefined,
			}),
		);
	});

	it('keeps replaying the stored plan while the credential is still missing', async () => {
		const { ctx } = makeContext(
			staleOutcome(),
			{ executionId: 'exec-1', status: 'success', data: {} },
			{
				workflowNodes: [
					{ name: 'Notion', type: 'n8n-nodes-base.notion', parameters: { operation: 'get' } },
				],
				workflowConnections: notionConnections,
			},
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.simulatedNodes).toBeUndefined(); // node not reached in this run result
		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({
			verificationPinData: { Notion: [{ page: 'mock' }] },
		});
	});

	it('blocks when credential reconciliation cannot load the live workflow', async () => {
		const { ctx } = makeContext(staleOutcome(), {
			executionId: 'exec-1',
			status: 'success',
			data: {},
		});
		vi.mocked(ctx.domainContext.workflowService!.getAsWorkflowJSON).mockRejectedValue(
			new Error('boom'),
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(false);
		expect(result.remediation?.reason).toBe('verification_graph_unavailable');
		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run).not.toHaveBeenCalled();
		expect(ctx.logger.warn).toHaveBeenCalledWith(
			'workflow_builder_verify_built_workflow: could not reconcile mocked-credential plan',
			expect.objectContaining({ workItemId: 'wi-1' }),
		);
	});
});

describe('workflow_builder_verify_built_workflow tool — trigger selection', () => {
	type TriggerInput = { workItemId: string; workflowId: string; triggerNodeName?: string };

	const triggerNodes = [
		{ nodeName: 'Trigger A', nodeType: 'n8n-nodes-base.webhook' },
		{ nodeName: 'Trigger B', nodeType: 'n8n-nodes-base.scheduleTrigger' },
	];
	const executeVerdict = (nodeName: string) => ({
		nodeName,
		verdict: 'execute' as const,
		reason: 'Reads data',
		confidence: 'high' as const,
		source: 'deterministic' as const,
	});
	const workflowConnections = {
		'Trigger A': { main: [[{ node: 'Step A', type: 'main', index: 0 }]] },
		'Trigger B': { main: [[{ node: 'Step B', type: 'main', index: 0 }]] },
	};
	const triggerAInput = { workItemId: 'wi-1', workflowId: 'wf-1', triggerNodeName: 'Trigger A' };
	const successfulA: ExecutionRunResult = {
		executionId: 'exec-a',
		status: 'success',
		executedNodeNames: ['Trigger A', 'Step A'],
	};
	const successfulB: ExecutionRunResult = {
		executionId: 'exec-b',
		status: 'success',
		executedNodeNames: ['Trigger B', 'Step B'],
	};
	const makeTrackedOutcome = (overrides: Partial<WorkflowBuildOutcome> = {}) =>
		makeBuildOutcome({
			triggerNodes,
			verificationProgress: {},
			nodeSimulationPlan: [executeVerdict('Step A'), executeVerdict('Step B')],
			...overrides,
		});

	function makeSequenceContext(
		initialOutcome: WorkflowBuildOutcome,
		connections: Record<string, unknown> = workflowConnections,
	) {
		return makeContext(initialOutcome, { status: 'success' }, { workflowConnections: connections });
	}

	it.each(['Trigger A', undefined])(
		'requires a successful retry after a previously verified trigger fails (%s)',
		async (failedTriggerName) => {
			const { ctx, getOutcome } = makeSequenceContext(makeTrackedOutcome());
			const run = ctx.domainContext.executionService.run;
			const triggerBInput = { ...triggerAInput, triggerNodeName: 'Trigger B' };

			run.mockResolvedValueOnce(successfulA).mockResolvedValueOnce(successfulB);
			await runTool(ctx, triggerAInput);
			await runTool(ctx, triggerBInput);
			expect(deriveWorkflowVerificationObligationFromOutcome('thread-1', getOutcome()).status).toBe(
				'verified',
			);

			run.mockResolvedValueOnce({ ...successfulA, status: 'error', error: 'Step A failed' });
			await runTool(ctx, { ...triggerAInput, triggerNodeName: failedTriggerName });
			expect(deriveWorkflowVerificationObligationFromOutcome('thread-1', getOutcome()).status).toBe(
				'ready_to_verify',
			);

			run.mockResolvedValueOnce(successfulB);
			await runTool(ctx, triggerBInput);
			expect(deriveWorkflowVerificationObligationFromOutcome('thread-1', getOutcome()).status).toBe(
				'ready_to_verify',
			);

			run.mockResolvedValueOnce({ ...successfulA, executedNodeNames: ['Trigger A'] });
			await runTool(ctx, triggerAInput);
			const incompleteRetry = deriveWorkflowVerificationObligationFromOutcome(
				'thread-1',
				getOutcome(),
			);
			expect(incompleteRetry.status).toBe('not_verifiable');
			expect(incompleteRetry.blockingReason).toContain('Step A');
			expect(incompleteRetry.blockingReason).not.toContain('Step B');

			run.mockResolvedValueOnce(successfulA);
			await runTool(ctx, triggerAInput);
			expect(deriveWorkflowVerificationObligationFromOutcome('thread-1', getOutcome()).status).toBe(
				'verified',
			);
		},
	);

	it('combines successful trigger runs through different Switch outputs', async () => {
		const { ctx, getOutcome } = makeSequenceContext(
			makeTrackedOutcome({
				nodeSimulationPlan: ['Switch', 'Step A', 'Step B'].map(executeVerdict),
			}),
			{
				'Trigger A': { main: [[{ node: 'Switch', type: 'main', index: 0 }]] },
				'Trigger B': { main: [[{ node: 'Switch', type: 'main', index: 0 }]] },
				Switch: {
					main: [
						[{ node: 'Step A', type: 'main', index: 0 }],
						[{ node: 'Step B', type: 'main', index: 0 }],
					],
				},
			},
		);
		ctx.domainContext.executionService.run
			.mockResolvedValueOnce({
				...successfulA,
				executedNodeNames: ['Trigger A', 'Switch', 'Step A'],
			})
			.mockResolvedValueOnce({
				...successfulB,
				executedNodeNames: ['Trigger B', 'Switch', 'Step B'],
			});

		await runTool(ctx, triggerAInput);
		expect(deriveWorkflowVerificationObligationFromOutcome('thread-1', getOutcome()).status).toBe(
			'ready_to_verify',
		);

		await runTool(ctx, { ...triggerAInput, triggerNodeName: 'Trigger B' });
		expect(deriveWorkflowVerificationObligationFromOutcome('thread-1', getOutcome()).status).toBe(
			'verified',
		);
	});

	it('records a fully covered pass without counting the other trigger branch as a gap', async () => {
		const { ctx, updateBuildOutcome } = makeContext(makeTrackedOutcome(), successfulA, {
			workflowConnections,
		});

		const result = await runTool(ctx, triggerAInput);

		expect(result.nodesNotReached).toBeUndefined();
		expect(updateBuildOutcome.mock.calls.at(-1)![1].verificationProgress).toMatchObject({
			'Trigger A': [{ evidence: { nodesExecuted: ['Trigger A', 'Step A'] } }],
		});
		expect(updateBuildOutcome.mock.calls.at(-1)![1].verification?.evidence?.triggerNodeName).toBe(
			'Trigger A',
		);
	});

	it('records a blocked result and preserves prior trigger passes when the graph cannot be loaded', async () => {
		const outcome = makeTrackedOutcome({ verificationProgress: passedA, verifyAttempts: 1 });
		const { ctx, getOutcome } = makeContext(outcome, successfulA, { workflowConnections });
		vi.mocked(ctx.domainContext.workflowService!.getAsWorkflowJSON).mockRejectedValueOnce(
			new Error('workflow unavailable'),
		);

		const result = await runTool(ctx, triggerAInput);

		expect(result.success).toBe(false);
		expect(getOutcome().verificationProgress).toEqual(outcome.verificationProgress);
		expect(getOutcome().verification).toMatchObject({
			success: false,
			failureSignature: 'verification_graph_unavailable',
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
	});

	const withoutTrigger = { workItemId: 'wi-1', workflowId: 'wf-1' };
	const invalidPasses: Array<[string, ExecutionRunResult, TriggerInput]> = [
		[
			'a failed execution',
			{ ...successfulA, status: 'error', error: 'Step A failed' },
			triggerAInput,
		],
		['a missing execution ID', { ...successfulA, executionId: undefined }, triggerAInput],
		[
			'a trigger that was not reached',
			{ ...successfulA, executedNodeNames: ['Step A'] },
			triggerAInput,
		],
		['a pass without a named trigger', successfulA, withoutTrigger],
		[
			'a trigger outside the build outcome',
			{ ...successfulA, executedNodeNames: ['Unknown Trigger'] },
			{ ...withoutTrigger, triggerNodeName: 'Unknown Trigger' },
		],
	];
	it.each(invalidPasses)(
		'does not record %s as a successful trigger pass',
		async (_name, runResult, input) => {
			const { ctx, getOutcome } = makeContext(
				makeTrackedOutcome({ nodeSimulationPlan: [executeVerdict('Step A')] }),
				runResult,
				{ workflowConnections },
			);

			await runTool(ctx, input);

			expect(Object.keys(getOutcome().verificationProgress ?? {})).toEqual([]);
		},
	);

	const passedA = {
		'Trigger A': [successfulVerification('Trigger A', ['Trigger A', 'Step A'])],
	};

	it('keeps the attempt and removes old coverage when the result cannot be saved', async () => {
		const { ctx, getOutcome } = makeSequenceContext(
			makeTrackedOutcome({
				verifyAttempts: MAX_VERIFY_ATTEMPTS - 1,
				verificationProgress: passedA,
			}),
		);
		ctx.domainContext.executionService.run.mockResolvedValueOnce(successfulA);
		vi.mocked(ctx.workflowTaskService.recordVerification).mockRejectedValueOnce(
			new Error('Save failed'),
		);
		await expect(runTool(ctx, triggerAInput)).rejects.toThrow('Save failed');
		expect(getOutcome().verifyAttempts).toBe(MAX_VERIFY_ATTEMPTS);
		expect(getOutcome().verificationProgress).toEqual({});
		expect(deriveWorkflowVerificationObligationFromOutcome('thread-1', getOutcome()).status).toBe(
			'blocked',
		);
		await runTool(ctx, triggerAInput);
		expect(ctx.domainContext.executionService.run).toHaveBeenCalledTimes(1);
	});

	it('combines repeated successful passes for the same trigger', async () => {
		const { ctx, getOutcome } = makeSequenceContext(
			makeTrackedOutcome({
				verificationProgress: passedA,
			}),
		);
		ctx.domainContext.executionService.run.mockResolvedValueOnce({
			...successfulA,
			executedNodeNames: ['Trigger A', 'Alternate Step'],
		});
		await runTool(ctx, triggerAInput);
		expect(getOutcome().verificationProgress?.['Trigger A']).toMatchObject([
			{ evidence: { nodesExecuted: ['Trigger A', 'Step A'] } },
			{ evidence: { nodesExecuted: ['Trigger A', 'Alternate Step'] } },
		]);
	});

	it('starts verification from the named trigger', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-monthly',
				status: 'success',
				data: { 'Post Summary': [{ ok: true }] },
			},
			{ workflowNodes: [{ name: 'First of Month', type: 'n8n-nodes-base.scheduleTrigger' }] },
		);

		await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			triggerNodeName: 'First of Month',
		});

		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({ triggerNodeName: 'First of Month' });
	});

	it('leaves the trigger auto-detected when no trigger is named', async () => {
		const { ctx } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-auto',
			status: 'success',
			data: { 'Post Movers': [{ ok: true }] },
		});

		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2]).toMatchObject({ triggerNodeName: undefined });
	});
});

describe('workflow_builder_verify_built_workflow tool — attached tools', () => {
	const verdict = (nodeName: string, simulated = false) => ({
		nodeName,
		verdict: simulated ? ('simulate' as const) : ('execute' as const),
		reason: simulated ? 'Writes data' : 'Reads data',
		confidence: 'high' as const,
		source: 'deterministic' as const,
	});
	const plan = [verdict('Agent'), verdict('Write', true)];

	it('blocks MCP tool simulation before execution without a named trigger', async () => {
		const { ctx, getOutcome } = makeContext(
			makeBuildOutcome({ nodeSimulationPlan: [verdict('Write', true)] }),
			{ status: 'success' },
		);
		vi.mocked(ctx.domainContext.workflowService!.getAsWorkflowJSON).mockResolvedValue(
			mcpToolWorkflow(),
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result).toMatchObject({
			success: false,
			remediation: { category: 'blocked', reason: 'unsupported_tool_simulation' },
			nodesNotReached: expect.arrayContaining(['MCP Server', 'Write']),
		});
		expect(result.error).toContain('Write (called by MCP Server)');
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.startVerification).not.toHaveBeenCalled();
		expect(getOutcome().verification).toMatchObject({
			success: false,
			failureSignature: 'unsupported_tool_simulation',
		});
	});

	it('records a blocked result when the saved pin summary cannot be loaded', async () => {
		const { ctx, getOutcome } = makeContext(makeBuildOutcome({ nodeSimulationPlan: plan }), {
			status: 'success',
		});
		const workflowService = ctx.domainContext.workflowService!;
		vi.mocked(workflowService.getAsWorkflowJSON).mockResolvedValue(agentToolWorkflow());
		workflowService.getPinnedDataSummary = vi
			.fn<NonNullable<InstanceAiWorkflowService['getPinnedDataSummary']>>()
			.mockRejectedValue(new Error('Pin summary unavailable'));

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result).toMatchObject({
			success: false,
			status: 'unknown',
			resolvedWorkItemId: 'wi-1',
			remediation: {
				category: 'blocked',
				shouldEdit: false,
				reason: 'verification_pin_summary_unavailable',
			},
		});
		expect(result.error).toContain('Retry verification');
		expect(result.executionId).toBeUndefined();
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.startVerification).not.toHaveBeenCalled();
		expect(getOutcome().verification).toMatchObject({
			attempted: true,
			success: false,
			status: 'unknown',
			failureSignature: 'verification_pin_summary_unavailable',
			evidence: { errorMessage: result.error },
		});
		expect(ctx.workflowTaskService.reportVerificationVerdict).toHaveBeenCalledWith(
			expect.objectContaining({
				verdict: 'failed_terminal',
				failureSignature: 'verification_pin_summary_unavailable',
			}),
		);
	});

	it.each([
		{ scripted: false, incomplete: false },
		{ scripted: true, incomplete: false },
		{ scripted: false, incomplete: true },
	])(
		'blocks after restoring model credentials, scripted=$scripted, incomplete=$incomplete',
		async ({ scripted, incomplete }) => {
			const workflow = agentToolWorkflow(2);
			const reason = incomplete ? 'incomplete_tool_simulation_plan' : 'unsupported_tool_simulation';
			const buildOutcome = makeBuildOutcome({
				mockedNodeNames: ['Model'],
				mockedCredentialsByNode: { Model: ['openAiApi'] },
				simulationFixtures: { Agent: [{ output: 'Fixture' }] },
				nodeSimulationPlan: [
					{ ...verdict('Agent', true), reason: CREDENTIALLESS_AI_ROOT_SIMULATION_REASON },
					...(incomplete ? [] : [verdict('Write', true)]),
					...(scripted ? [{ ...verdict('Gate', true), haltBranch: true }] : []),
				],
				waitGateScripts: scripted
					? [
							{
								nodeName: 'Gate',
								cutEdge: { source: 'Revise', target: 'Format' },
								decisions: [{ label: 'approve', items: [{ approved: true }] }],
							},
						]
					: undefined,
			});
			const { ctx, getOutcome } = makeContext(
				buildOutcome,
				{ status: 'success' },
				{
					availableCredentials: [
						{ id: 'model-credential', name: 'Model account', type: 'openAiApi' },
					],
				},
			);
			vi.mocked(ctx.domainContext.workflowService!.getAsWorkflowJSON).mockResolvedValue(workflow);
			const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });
			expect(result).toMatchObject({
				success: false,
				remediation: {
					category: 'blocked',
					shouldEdit: false,
					reason,
				},
			});
			expect(result.error).toContain('Write');
			expect(result.executionId).toBeUndefined();
			expect(result.simulatedNodes).toBeUndefined();
			expect(result.nodesNotReached).toContain('Write');
			expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
			expect(getOutcome().nodeSimulationPlan).toContainEqual(
				expect.objectContaining({ nodeName: 'Agent', verdict: 'execute' }),
			);
			expect(getOutcome().verification).toMatchObject({
				success: false,
				failureSignature: reason,
				evidence: { nodesNotReached: expect.arrayContaining(['Write']) },
			});
			expect(ctx.workflowTaskService.reportVerificationVerdict).toHaveBeenCalledWith(
				expect.objectContaining({
					verdict: 'failed_terminal',
					failureSignature: reason,
				}),
			);
		},
	);

	it.each([0, 1])(
		'keeps tools beneath a saved pinned Agent v2 unverified with %i pinned items',
		async (itemCount) => {
			const workflow = agentToolWorkflow(2);
			const { ctx, getOutcome } = makeContext(makeBuildOutcome({ nodeSimulationPlan: plan }), {
				executionId: 'exec-parent',
				status: 'success',
				executedNodeNames: ['Trigger', 'Agent'],
			});
			const workflowService = ctx.domainContext.workflowService!;
			vi.mocked(workflowService.getAsWorkflowJSON).mockResolvedValue(workflow);
			workflowService.getPinnedDataSummary = vi
				.fn<NonNullable<InstanceAiWorkflowService['getPinnedDataSummary']>>()
				.mockResolvedValue([{ nodeName: 'Agent', itemCount }]);

			const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

			expect(result.success).toBe(true);
			expect(result.executionId).toBe('exec-parent');
			expect(result.nodesNotReached).toEqual(['Write']);
			expect(result.simulatedNodes).toBeUndefined();
			expect(ctx.domainContext.executionService.run).toHaveBeenCalledWith(
				'wf-1',
				undefined,
				expect.objectContaining({ verificationPinData: { Write: [{}] } }),
			);
			expect(getOutcome().verification).toMatchObject({
				success: true,
				evidence: { nodesNotReached: ['Write'] },
			});
		},
	);

	it('rejects a non-trigger with a simulated tool without recording a verification failure', async () => {
		const workflow = agentToolWorkflow(2);
		const { ctx, getOutcome, updateBuildOutcome } = makeContext(
			makeBuildOutcome({ nodeSimulationPlan: plan }),
			{ status: 'success' },
		);
		vi.mocked(ctx.domainContext.workflowService!.getAsWorkflowJSON).mockResolvedValue(workflow);

		const result = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			triggerNodeName: 'Agent',
		});

		expect(result.success).toBe(false);
		expect(result.error).toContain('Could not find trigger "Agent" in this workflow.');
		expect(result.remediation).toBeUndefined();
		expect(result.executionId).toBeUndefined();
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.startVerification).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.reportVerificationVerdict).not.toHaveBeenCalled();
		expect(updateBuildOutcome).not.toHaveBeenCalled();
		expect(getOutcome().verification).toBeUndefined();
	});

	it('keeps tools beneath a simulated parent unverified', async () => {
		const workflow = agentToolWorkflow(2, 3);
		const { ctx } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [verdict('Agent', true), verdict('Nested'), verdict('Write', true)],
			}),
			{ executionId: 'exec-parent', status: 'success', executedNodeNames: ['Trigger', 'Agent'] },
		);
		vi.mocked(ctx.domainContext.workflowService!.getAsWorkflowJSON).mockResolvedValue(workflow);
		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });
		expect(result.success).toBe(true);
		expect(result.nodesNotReached).toEqual(['Nested', 'Write']);
		expect(result.simulatedNodes?.some((node) => node.nodeName === 'Write')).not.toBe(true);
		expect(result.coverageNote).toContain('Agent tool calls, and simulated parents');
		expect(ctx.domainContext.executionService.run).toHaveBeenCalledTimes(1);
	});

	it('includes tools in scoped coverage and aggregates successful trigger passes', async () => {
		const workflow = agentToolWorkflow();
		workflow.nodes.push(
			agentToolNode('Other Trigger', 'n8n-nodes-base.manualTrigger'),
			agentToolNode('Other Agent', '@n8n/n8n-nodes-langchain.agent', { typeVersion: 3.1 }),
			agentToolNode('Other Write', 'n8n-nodes-base.slackTool'),
		);
		workflow.connections['Other Trigger'] = {
			main: [[{ node: 'Other Agent', type: 'main', index: 0 }]],
		};
		workflow.connections['Other Write'] = {
			ai_tool: [[{ node: 'Other Agent', type: 'ai_tool', index: 0 }]],
		};
		const { ctx, getOutcome } = makeContext(
			makeBuildOutcome({
				nodeSimulationPlan: [...plan, verdict('Other Agent'), verdict('Other Write', true)],
				triggerNodes: [
					{ nodeName: 'Trigger', nodeType: 'n8n-nodes-base.manualTrigger' },
					{ nodeName: 'Other Trigger', nodeType: 'n8n-nodes-base.manualTrigger' },
				],
				verificationProgress: {},
			}),
			{ status: 'success' },
			{ workflowNodes: workflow.nodes, workflowConnections: workflow.connections },
		);
		ctx.domainContext.executionService.run
			.mockResolvedValueOnce({
				status: 'success',
				executionId: 'exec-a',
				executedNodeNames: ['Trigger', 'Agent'],
			})
			.mockResolvedValueOnce({
				status: 'success',
				executionId: 'exec-b',
				executedNodeNames: ['Other Trigger', 'Other Agent', 'Other Write'],
			})
			.mockResolvedValueOnce({
				status: 'success',
				executionId: 'exec-c',
				executedNodeNames: ['Trigger', 'Agent', 'Write'],
			});
		const first = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			triggerNodeName: 'Trigger',
		});
		expect(first.nodesNotReached).toEqual(['Write']);
		expect(first.simulatedNodes).toBeUndefined();
		expect(first.simulationNote).toBeUndefined();
		expect(ctx.domainContext.executionService.run.mock.calls[0][2].verificationPinData).toEqual({
			Write: [{}],
			'Other Write': [{}],
		});
		const second = await runTool(ctx, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
			triggerNodeName: 'Other Trigger',
		});
		expect(second.simulatedNodes).toEqual([{ nodeName: 'Other Write', reason: 'Writes data' }]);
		expect(second.simulationNote).toContain('Other Write');
		expect(second.simulationNote).not.toContain('no real external writes');
		expect(getOutcome().verification?.claim?.nodesNotReached).toEqual(['Write']);
		await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1', triggerNodeName: 'Trigger' });
		expect(getOutcome().verification?.claim?.nodesNotReached).toEqual([]);
		expect(
			getOutcome()
				.verification?.claim?.simulatedNodes.map((node) => node.nodeName)
				.sort(),
		).toEqual(['Other Write', 'Write']);
	});
});

describe('workflow_builder_verify_built_workflow tool — publish state', () => {
	it('warns that the fix is not live when the published version is an older one', async () => {
		const { ctx, getOutcome } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-1',
				status: 'success',
				data: { 'Form Trigger': {} },
				workflowVersionId: 'draft-2',
			},
			{ workflowHead: { versionId: 'draft-2', activeVersionId: 'published-1' } },
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.claim?.liveState).toBe('live-stale');
		expect(result.claim?.verifiedVersionId).toBe('draft-2');
		expect(result.liveStateNote).toContain('The live version is still the previous one');
		expect(result.liveStateNote).toContain('Do NOT describe the workflow as live');
		// The persisted claim carries it too: later turns read this record, not
		// the tool result.
		expect(getOutcome().verification?.claim?.liveState).toBe('live-stale');
	});

	it('states the stale live version without asking to publish a failed run', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-1',
				status: 'error',
				error: 'Send Email failed',
				data: { 'Form Trigger': {} },
				workflowVersionId: 'draft-2',
			},
			{ workflowHead: { versionId: 'draft-2', activeVersionId: 'published-1' } },
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.claim?.level).toBe('failed');
		expect(result.liveStateNote).toContain('The live version is still the previous one');
		expect(result.liveStateNote).not.toMatch(/ask the user whether/i);
	});

	it('says nothing about publishing when the published version is the verified one', async () => {
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-1',
				status: 'success',
				data: { 'Form Trigger': {} },
				workflowVersionId: 'draft-2',
			},
			{ workflowHead: { versionId: 'draft-2', activeVersionId: 'draft-2' } },
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.claim?.liveState).toBe('live-current');
		expect(result.liveStateNote).toBeUndefined();
	});

	it('names the version the execution ran, not one saved while the run was in flight', async () => {
		// A save landing mid-run moves the workflow head. The execution keeps
		// running the version it started with, and the claim must name that one.
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-1',
				status: 'success',
				data: { 'Form Trigger': {} },
				workflowVersionId: 'draft-2',
			},
			{ workflowHead: { versionId: 'draft-3', activeVersionId: 'published-1' } },
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.claim?.verifiedVersionId).toBe('draft-2');
		expect(result.claim?.liveState).toBe('live-stale');
	});

	it('reads the published version after the run, so a publish mid-run is not called stale', async () => {
		// Starts stale, and the user publishes the verified draft while the run
		// is in flight. Only a lookup that happens after the run sees that.
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{
				executionId: 'exec-1',
				status: 'success',
				data: { 'Form Trigger': {} },
				workflowVersionId: 'draft-2',
			},
			{ workflowHead: { versionId: 'draft-2', activeVersionId: 'published-1' } },
		);
		const head = vi.mocked(ctx.domainContext.workflowService!.getWorkflowHead);
		vi.mocked(ctx.domainContext.executionService.run).mockImplementation(async () => {
			head.mockResolvedValue({
				versionId: 'draft-2',
				activeVersionId: 'draft-2',
				updatedAt: 0,
			});
			await Promise.resolve();
			return {
				executionId: 'exec-1',
				status: 'success',
				data: { 'Form Trigger': {} },
				workflowVersionId: 'draft-2',
			};
		});

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.claim?.liveState).toBe('live-current');
		expect(result.liveStateNote).toBeUndefined();
	});

	it('leaves publish state unknown when the run reported no version', async () => {
		// The head is published and equals its own draft, so substituting it
		// would report `live-current` — "production is proven" — for a run whose
		// version nobody knows.
		const { ctx } = makeContext(
			makeBuildOutcome(),
			{ executionId: 'exec-1', status: 'success', data: { 'Form Trigger': {} } },
			{ workflowHead: { versionId: 'published-1', activeVersionId: 'published-1' } },
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.claim?.liveState).toBeUndefined();
		expect(result.claim?.verifiedVersionId).toBeUndefined();
	});

	it('leaves the claim without publish state when the lookup fails', async () => {
		const { ctx } = makeContext(makeBuildOutcome(), {
			executionId: 'exec-1',
			status: 'success',
			data: { 'Form Trigger': {} },
			workflowVersionId: 'draft-2',
		});
		vi.mocked(ctx.domainContext.workflowService!.getWorkflowHead).mockRejectedValue(
			new Error('no access'),
		);

		const result = await runTool(ctx, { workItemId: 'wi-1', workflowId: 'wf-1' });

		expect(result.success).toBe(true);
		expect(result.claim?.liveState).toBeUndefined();
		expect(result.liveStateNote).toBeUndefined();
	});
});

describe('workflow_builder_verify_built_workflow tool — request hosts', () => {
	const executeVerdict = (nodeName: string) => ({
		nodeName,
		verdict: 'execute' as const,
		reason: 'HTTP GET request — read-only by HTTP semantics',
		confidence: 'high' as const,
		source: 'deterministic' as const,
	});
	const workflowNodes = [
		{ name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
		{
			name: 'Fetch',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { method: 'GET', url: 'https://api.example.com/items' },
		},
	];

	function setup(tracker = createDomainAccessTracker()) {
		const context = makeContext(
			makeBuildOutcome({ nodeSimulationPlan: [executeVerdict('Fetch')] }),
			{ executionId: 'exec-1', status: 'success', data: {} },
			{ workflowNodes },
		);
		context.ctx.domainContext.domainAccessTracker = tracker;
		const tool = createVerifyBuiltWorkflowTool(context.ctx as unknown as OrchestrationContext);
		return { ...context, tool };
	}

	it('asks for the host before it runs a request node the user has not allowed', async () => {
		const { ctx, tool } = setup();
		const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

		const payload = await executeTool(
			tool,
			{ workItemId: 'wi-1', workflowId: 'wf-1' },
			{ suspend },
		);

		expect(suspend).toHaveBeenCalledTimes(1);
		expect(payload).toMatchObject({
			domainAccess: { url: 'https://api.example.com/items', host: 'api.example.com' },
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.startVerification).not.toHaveBeenCalled();
	});

	it('runs the request node for real after the user allows the host', async () => {
		const { ctx, tool } = setup();
		const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));
		const card = await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });

		const result = await executeTool<VerifyBuiltWorkflowOutput>(
			tool,
			{ workItemId: 'wi-1', workflowId: 'wf-1' },
			{
				suspend,
				resumeData: { approved: true, domainAccessAction: 'allow_once' },
				suspendPayload: card,
			},
		);

		expect(suspend).toHaveBeenCalledTimes(1);
		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run).toHaveBeenCalledTimes(1);
		expect(run.mock.calls[0][2].verificationPinData).toBeUndefined();
		expect(result.simulatedNodes).toBeUndefined();
	});

	it('does not run verification after the user denies the host', async () => {
		const { ctx, tool } = setup();
		const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));
		const card = await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });

		const result = await executeTool<VerifyBuiltWorkflowOutput>(
			tool,
			{ workItemId: 'wi-1', workflowId: 'wf-1' },
			{ suspend, resumeData: { approved: false }, suspendPayload: card },
		);

		expect(result).toMatchObject({
			success: false,
			remediation: { reason: 'request_host_denied' },
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		// The denial is not saved on the work item, so a later call asks again.
		expect(ctx.workflowTaskService.reportVerificationVerdict).not.toHaveBeenCalled();
		expect(ctx.workflowTaskService.updateBuildOutcome).not.toHaveBeenCalled();

		const nextCard = await executeTool(
			tool,
			{ workItemId: 'wi-1', workflowId: 'wf-1' },
			{ suspend },
		);
		expect(nextCard).toMatchObject({ domainAccess: { host: 'api.example.com' } });
		expect(suspend).toHaveBeenCalledTimes(2);
	});

	it('asks about a request whose destination is known only at runtime', async () => {
		const context = makeContext(
			makeBuildOutcome({ nodeSimulationPlan: [executeVerdict('Fetch')] }),
			{ executionId: 'exec-1', status: 'success', data: {} },
			{
				workflowNodes: [
					workflowNodes[0],
					{ ...workflowNodes[1], parameters: { method: 'GET', url: '={{ $json.url }}' } },
				],
			},
		);
		context.ctx.domainContext.domainAccessTracker = createDomainAccessTracker();
		const tool = createVerifyBuiltWorkflowTool(context.ctx as unknown as OrchestrationContext);
		const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

		const card = await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });
		expect(card).toMatchObject({ domainAccess: { requests: [{ url: '={{ $json.url }}' }] } });
		expect(context.ctx.domainContext.executionService.run).not.toHaveBeenCalled();

		await executeTool<VerifyBuiltWorkflowOutput>(
			tool,
			{ workItemId: 'wi-1', workflowId: 'wf-1' },
			{
				suspend,
				resumeData: { approved: true, domainAccessAction: 'allow_once' },
				suspendPayload: card,
			},
		);

		const run = vi.mocked(context.ctx.domainContext.executionService.run);
		expect(run).toHaveBeenCalledTimes(1);
		expect(run.mock.calls[0][2].verificationPinData).toBeUndefined();
	});

	it('runs the request node without a card when the thread already allows the host', async () => {
		const { ctx, tool } = setup(
			createDomainAccessTracker({ grantedKeys: new Set(['fetch-url:api.example.com']) }),
		);
		const suspend = vi.fn();

		await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });

		expect(suspend).not.toHaveBeenCalled();
		const run = vi.mocked(ctx.domainContext.executionService.run);
		expect(run.mock.calls[0][2].verificationPinData).toBeUndefined();
	});

	it('does not run verification when the call cannot show a card', async () => {
		const { ctx, tool } = setup();

		const result = await executeTool<VerifyBuiltWorkflowOutput>(tool, {
			workItemId: 'wi-1',
			workflowId: 'wf-1',
		});

		expect(result).toMatchObject({
			success: false,
			remediation: { reason: 'request_host_needs_approval' },
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
	});

	it('checks fixture overrides before it asks for a host', async () => {
		const { ctx, tool } = setup();
		const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

		const result = await executeTool<VerifyBuiltWorkflowOutput>(
			tool,
			{ workItemId: 'wi-1', workflowId: 'wf-1', fixtureOverrides: { Fetch: [{ id: 1 }] } },
			{ suspend },
		);

		expect(suspend).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			success: false,
			remediation: { reason: 'invalid_fixture_override' },
		});
		expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
	});

	describe('with a tool that verification cannot simulate', () => {
		function setupAgentTool(url: string) {
			const workflow = agentToolWorkflow(2);
			workflow.nodes[2] = agentToolNode('Write', 'n8n-nodes-base.httpRequestTool', {
				parameters: { method: 'GET', url },
			});
			const context = makeContext(
				makeBuildOutcome({
					nodeSimulationPlan: [executeVerdict('Agent'), executeVerdict('Write')],
				}),
				{ executionId: 'exec-1', status: 'success', data: {} },
			);
			vi.mocked(context.ctx.domainContext.workflowService!.getAsWorkflowJSON).mockResolvedValue(
				workflow,
			);
			context.ctx.domainContext.domainAccessTracker = createDomainAccessTracker();
			const tool = createVerifyBuiltWorkflowTool(context.ctx as unknown as OrchestrationContext);
			return { ...context, tool };
		}

		it('asks about a tool whose destination is known only at runtime', async () => {
			const { ctx, tool } = setupAgentTool('={{ $fromAI("url") }}');
			const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

			const card = await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });

			expect(card).toMatchObject({
				domainAccess: { requests: [{ url: '={{ $fromAI("url") }}' }] },
			});
			expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		});

		it('does not run verification when the user denies the tool host', async () => {
			const { ctx, tool } = setupAgentTool('https://api.example.com/items');
			const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));
			const card = await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });
			expect(card).toMatchObject({ domainAccess: { host: 'api.example.com' } });

			const result = await executeTool<VerifyBuiltWorkflowOutput>(
				tool,
				{ workItemId: 'wi-1', workflowId: 'wf-1' },
				{ suspend, resumeData: { approved: false }, suspendPayload: card },
			);

			expect(result).toMatchObject({
				success: false,
				remediation: { reason: 'request_host_denied' },
			});
			expect(ctx.domainContext.executionService.run).not.toHaveBeenCalled();
		});

		it('runs the tool for real when the user allows its host', async () => {
			const { ctx, tool } = setupAgentTool('https://api.example.com/items');
			const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));
			const card = await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });

			await executeTool<VerifyBuiltWorkflowOutput>(
				tool,
				{ workItemId: 'wi-1', workflowId: 'wf-1' },
				{
					suspend,
					resumeData: { approved: true, domainAccessAction: 'allow_once' },
					suspendPayload: card,
				},
			);

			expect(ctx.domainContext.executionService.run).toHaveBeenCalledTimes(1);
		});
	});

	describe('with several hosts', () => {
		const twoHostNodes = [
			...workflowNodes,
			{
				name: 'Lookup',
				type: 'n8n-nodes-base.httpRequest',
				parameters: { method: 'GET', url: 'https://lookup.example.org/v1' },
			},
		];

		function setupTwoHosts() {
			const context = makeContext(
				makeBuildOutcome({
					nodeSimulationPlan: [executeVerdict('Fetch'), executeVerdict('Lookup')],
				}),
				{ executionId: 'exec-1', status: 'success', data: {} },
				{ workflowNodes: twoHostNodes },
			);
			context.ctx.domainContext.domainAccessTracker = createDomainAccessTracker();
			const tool = createVerifyBuiltWorkflowTool(context.ctx as unknown as OrchestrationContext);
			return { ...context, tool };
		}

		it('asks about every host on one card and runs once after one answer', async () => {
			const { ctx, tool } = setupTwoHosts();
			const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));
			const card = await executeTool(tool, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });

			expect(card).toMatchObject({
				domainAccess: {
					requests: [
						{ host: 'api.example.com', url: 'https://api.example.com/items' },
						{ host: 'lookup.example.org', url: 'https://lookup.example.org/v1' },
					],
				},
			});

			await executeTool<VerifyBuiltWorkflowOutput>(
				tool,
				{ workItemId: 'wi-1', workflowId: 'wf-1' },
				{
					suspend,
					resumeData: { approved: true, domainAccessAction: 'allow_once' },
					suspendPayload: card,
				},
			);

			expect(suspend).toHaveBeenCalledTimes(1);
			const run = vi.mocked(ctx.domainContext.executionService.run);
			expect(run).toHaveBeenCalledTimes(1);
			expect(run.mock.calls[0][2].verificationPinData).toBeUndefined();
		});

		it.each(['approve', 'ask'] as const)(
			'reviews every host at once in Auto mode (%s)',
			async (decision) => {
				const { ctx, tool } = setupTwoHosts();
				const judge = vi.fn(async () => await Promise.resolve({ decision, reason: 'stub' }));
				const wrapped = applyApprovalReview(createToolRegistry([[tool.name, tool]]), {
					approvalReviewer: { judge, onReviewed: vi.fn() },
					logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
				}).get(tool.name)!;
				const suspend = vi.fn(async (payload: unknown) => await Promise.resolve(payload));

				await executeTool(wrapped, { workItemId: 'wi-1', workflowId: 'wf-1' }, { suspend });

				expect(judge).toHaveBeenCalledTimes(1);
				expect(judge).toHaveBeenCalledWith(
					expect.objectContaining({
						message: expect.stringMatching(
							/https:\/\/api\.example\.com\/items[\s\S]*https:\/\/lookup\.example\.org\/v1/,
						),
					}),
				);
				const run = vi.mocked(ctx.domainContext.executionService.run);
				if (decision === 'approve') {
					// No host is left over for a card that the review did not see.
					expect(suspend).not.toHaveBeenCalled();
					expect(run).toHaveBeenCalledTimes(1);
					expect(run.mock.calls[0][2].verificationPinData).toBeUndefined();
				} else {
					expect(suspend).toHaveBeenCalledTimes(1);
					expect(suspend.mock.calls[0][0]).toMatchObject({
						askReason: { kind: 'judge' },
						domainAccess: { requests: expect.arrayContaining([expect.anything()]) },
					});
					expect(run).not.toHaveBeenCalled();
				}
			},
		);
	});
});
