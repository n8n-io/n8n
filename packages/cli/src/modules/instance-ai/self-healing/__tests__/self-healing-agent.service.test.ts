import type {
	FinishReason,
	Workspace,
	ObservationLogObserverMemory,
	CheckpointStore,
} from '@n8n/agents';
import { getWorkspaceRoot } from '@n8n/agents/sandbox';
import { DEFAULT_INSTANCE_AI_PERMISSIONS, type WorkflowSuggestionBaseline } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { InstanceWriteAccessService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { User, WorkflowDependencyRepository } from '@n8n/db';
import { ConflictError, ForbiddenError } from '@n8n/errors';
import type { ErrorReporter } from 'n8n-core';
import {
	createInstanceAiTraceContext,
	createSelfHealingAgent,
	OutsideThreadProjectError,
	type InstanceAiContext,
	type InstanceAiTraceContext,
	type SelfHealingOutput,
} from '@n8n/instance-ai';
import { mock } from 'vitest-mock-extended';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';

import type { AiUsageService } from '@/services/ai-usage.service';

import type { SystemAgentTurnOutcome } from '@/modules/agents/system-agents/system-agent.types';
import type { InstanceAiAdapterService } from '../../instance-ai.adapter.service';
import type { InstanceAiCreditService } from '../../instance-ai-credit.service';
import { InstanceAiErrorReporterService } from '../../instance-ai-error-reporter.service';
import type { InstanceAiModelService } from '../../instance-ai-model.service';
import type { InstanceAiSettingsService } from '../../instance-ai-settings.service';
import type { WorkflowSuggestionService } from '../../workflow-suggestions/workflow-suggestion.service';
import { SelfHealingAgentService } from '../self-healing-agent.service';
import type { SelfHealingRunInput } from '../self-healing-run';
import type { SelfHealingExecutionReferenceService } from '../self-healing-execution-reference.service';
import type { SelfHealingCandidateService } from '../self-healing-candidate.service';
import type { CandidateWorkflowResult } from '../candidate-workflow';
import type { SelfHealingConfigurationService } from '../self-healing-configuration.service';

vi.mock('@n8n/instance-ai', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/instance-ai')>()),
	createSelfHealingAgent: vi.fn(),
	createInstanceAiTraceContext: vi.fn(),
}));
vi.mock('@n8n/agents/sandbox', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/agents/sandbox')>()),
	getWorkspaceRoot: vi.fn().mockResolvedValue('/workspace'),
}));

const user = mock<User>({ id: 'actor', disabled: false });
const modelFetch = vi.fn();
const baseline: WorkflowSuggestionBaseline = {
	workflowId: 'workflow',
	projectId: 'project',
	backgroundUserId: user.id,
	expectedBaseline: {
		savedVersionId: 'v1',
		publishedVersionId: 'v1',
		checksum: 'checksum',
		versionCounter: 1,
		latestPublishHistoryEventId: null,
	},
	original: {
		name: 'Captured workflow',
		nodes: [
			{
				id: 'node-id',
				name: 'Original node',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [0, 0],
				parameters: { value: 'original value' },
			},
		],
		connections: {},
		settings: { timezone: 'Europe/Prague' },
	},
};
const subWorkflow: WorkflowSuggestionBaseline = {
	...baseline,
	workflowId: 'sub-workflow',
	original: {
		name: 'Captured sub-workflow',
		nodes: [{ ...baseline.original.nodes[0], id: 'sub-node-id', name: 'Sub-workflow node' }],
		connections: {},
	},
};
const input: SelfHealingRunInput = {
	user,
	baseline,
	configurationId: 1,
	includeSubWorkflows: false,
	executionId: '123',
};
const triggeringFile = 'src/workflows/captured-workflow.workflow.ts';
const subWorkflowFile = 'src/workflows/captured-sub-workflow.workflow.ts';
const validOutput: SelfHealingOutput = {
	outcome: 'needs_you',
	summary: 'Check the credentials.',
	report: 'The connection needs setup.',
	candidateWorkflowIds: [],
};

describe('SelfHealingAgentService', () => {
	const config = mock<GlobalConfig>({
		instanceAi: {
			thinkingEnabled: false,
			maxOutputTokens: 20_000,
			modelRequestLabels: true,
		},
		ai: {},
	});
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const errorReporter = mock<ErrorReporter>();
	const suggestions = mock<WorkflowSuggestionService>();
	const executions = mock<SelfHealingExecutionReferenceService>();
	const adapter = mock<InstanceAiAdapterService>();
	const models = mock<InstanceAiModelService>();
	const settings = mock<InstanceAiSettingsService>();
	const writeAccess = mock<InstanceWriteAccessService>();
	const aiUsage = mock<AiUsageService>();
	const credits = mock<InstanceAiCreditService>();
	const candidates = mock<SelfHealingCandidateService>();
	const configurations = mock<SelfHealingConfigurationService>();
	const dependencies = mock<WorkflowDependencyRepository>();
	const workspace = mock<Workspace>();
	const service = new SelfHealingAgentService(
		config,
		logger,
		suggestions,
		executions,
		adapter,
		models,
		settings,
		writeAccess,
		aiUsage,
		credits,
		candidates,
		new InstanceAiErrorReporterService(logger, errorReporter),
		configurations,
		dependencies,
	);
	const subWorkflowInput = { ...input, includeSubWorkflows: true };
	const verifyFirst = (...workflowIds: string[]) =>
		vi
			.mocked(createSelfHealingAgent)
			.mockImplementationOnce(async ({ context, verifyCandidate }) => {
				for (const workflowId of workflowIds) {
					await context.workflowService.get(workflowId);
					await verifyCandidate({
						workflowId,
						filePath: workflowId === subWorkflow.workflowId ? subWorkflowFile : triggeringFile,
					});
				}
				return mock<Awaited<ReturnType<typeof createSelfHealingAgent>>>();
			});
	let controller: AbortController;
	const persistence = {
		memory: mock<ObservationLogObserverMemory>(),
		checkpointStore: mock<CheckpointStore>(),
	};
	let options: Parameters<SelfHealingAgentService['prepareHostedTurn']>[1];
	let outcome: SystemAgentTurnOutcome;
	let finishReason: FinishReason;
	let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
	let stepCount: number;
	let submission: SelfHealingOutput | undefined;

	beforeEach(() => {
		vi.clearAllMocks();
		configurations.hasReviewerWhoCanEditAll.mockResolvedValue(true);
		configurations.canActOn.mockResolvedValue(true);
		dependencies.isCalledBy.mockImplementation(
			async (workflowId) => workflowId === subWorkflow.workflowId,
		);
		suggestions.captureBaseline.mockResolvedValue(subWorkflow);
		suggestions.getPendingResultId.mockResolvedValue(undefined);
		controller = new AbortController();
		candidates.verify.mockResolvedValue({
			filePath: triggeringFile,
			validation: { success: true, warnings: [] },
		} as never);
		vi.mocked(getWorkspaceRoot).mockResolvedValue('/workspace');
		options = {
			threadId: 'internal-thread',
			runId: 'host-run',
			signal: controller.signal,
			getWorkspace: vi.fn().mockResolvedValue(workspace),
			createProxyRunConfig: vi.fn().mockResolvedValue({}),
			assertCreditsAvailable: vi.fn().mockResolvedValue(undefined),
			onComplete: vi.fn(),
			getAbortReason: () => 'shutdown',
		};
		suggestions.requireEditor.mockResolvedValue(user);
		suggestions.requireCurrentBaseline.mockResolvedValue(user);
		executions.validateReference.mockResolvedValue(undefined);
		settings.getPermissions.mockReturnValue({ ...DEFAULT_INSTANCE_AI_PERMISSIONS });
		models.resolveAgentModelConfig.mockResolvedValue('test/model');
		models.getLabeledModelFetch.mockReturnValue(modelFetch);
		adapter.createContext.mockReturnValue(
			mock<InstanceAiContext>({ workflowService: mock<InstanceAiContext['workflowService']>() }),
		);
		aiUsage.isParameterValueSharingAllowed.mockResolvedValue(true);
		credits.claimRunUsage.mockResolvedValue(0.25);
		models.isProxyEnabled.mockReturnValue(true);
		outcome = { status: 'completed', executionId: 'sdk-run' };
		finishReason = 'stop';
		stepCount = 0;
		usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
		submission = validOutput;
	});

	it.each(['require_approval', 'blocked', 'always_allow'] as const)(
		'respects blocked research and handles %s without interactive approval',
		async (permission) => {
			const permissions = {
				...DEFAULT_INSTANCE_AI_PERMISSIONS,
				fetchUrl: permission,
				webSearch: permission,
			};
			settings.getPermissions.mockReturnValueOnce(permissions);

			await runTurn();

			expect(createSelfHealingAgent).toHaveBeenCalledWith(
				expect.objectContaining({
					context: expect.objectContaining({
						permissions: {
							...permissions,
							fetchUrl: permission === 'blocked' ? 'blocked' : 'always_allow',
							webSearch: permission === 'blocked' ? 'blocked' : 'always_allow',
						},
					}),
				}),
			);
			expect(permissions.fetchUrl).toBe(permission);
			expect(permissions.webSearch).toBe(permission);
		},
	);

	it('passes the resolved utility model to the context', async () => {
		models.resolveUtilityModelConfig.mockResolvedValueOnce('anthropic/claude-haiku-5-5');

		await runTurn();

		expect(models.resolveUtilityModelConfig).toHaveBeenCalledWith(
			user,
			'test/model',
			expect.objectContaining({
				proxyContext: { runId: options.runId, threadId: options.threadId },
			}),
		);
		expect(adapter.createContext).toHaveBeenCalledWith(
			user,
			expect.objectContaining({ utilityModelId: 'anthropic/claude-haiku-5-5' }),
		);
	});

	const helperReport = {
		helper: 'verification-simulation-fixtures',
		model: 'anthropic/claude-haiku-5-5',
		usage: { promptTokens: 2000, completionTokens: 500, totalTokens: 2500 },
		reportId: 'report-1',
	};

	async function prepare(runInput = input) {
		return await service.prepareHostedTurn(runInput, options, persistence);
	}

	function completedResult() {
		return vi.mocked(options.onComplete).mock.calls[0][0];
	}

	async function runTurn(runInput = input, reportIds: string[] = []) {
		const handle = await prepare(runInput);
		const { onHelperUsage } = adapter.createContext.mock.calls[0][1] ?? {};
		for (const reportId of reportIds) void onHelperUsage?.({ ...helperReport, reportId });
		if (submission)
			vi.mocked(createSelfHealingAgent).mock.calls[0][0].submitInvestigation(submission);
		for (let i = 0; i < stepCount; i++) handle.onChunk?.({ type: 'start-step' });
		handle.onChunk?.({ type: 'finish', finishReason, usage });
		await handle.onSettled?.(outcome);
		return completedResult();
	}

	it('records the model calls of the turn for the workflow execution that failed', async () => {
		const handle = await prepare();

		expect(handle.modelCallContext).toEqual({
			workflowId: baseline.workflowId,
			executionId: input.executionId,
		});
	});

	it('adds the credits of verification helper calls to the run total', async () => {
		credits.claimHelperUsage.mockImplementation(
			async () => await new Promise((resolve) => setTimeout(() => resolve(0.05), 5)),
		);
		const result = await runTurn(input, ['report-1', 'report-2']);

		expect(credits.claimHelperUsage).toHaveBeenCalledWith(
			user,
			options.threadId,
			options.runId,
			expect.objectContaining({ reportId: 'report-1' }),
			'self_healing',
		);
		expect(result.usage).toMatchObject({ credits: 0.35 });
	});

	it('keeps null credits when the run claim fails, even with helper credits', async () => {
		credits.claimHelperUsage.mockResolvedValue(0.05);
		credits.claimRunUsage.mockResolvedValueOnce(undefined);
		const result = await runTurn(input, ['report-1']);

		expect(result.usage).toMatchObject({ credits: null });
	});

	it('retains cumulative usage and counts the interrupted step when the stream fails', async () => {
		const handle = await prepare();
		handle.onChunk?.({ type: 'start-step' });
		handle.onChunk?.({ type: 'finish-step' });
		for (const completionTokens of [2, 5]) {
			handle.onChunk?.({
				type: 'usage',
				model: 'test/model',
				usage: { promptTokens: 10, completionTokens, totalTokens: 10 + completionTokens },
			});
		}
		handle.onChunk?.({ type: 'start-step' });
		await handle.onSettled?.({
			status: 'errored',
			executionId: 'agents-execution',
			error: new Error('stream failed'),
		});
		expect(credits.claimRunUsage).toHaveBeenCalledWith(
			user,
			options.threadId,
			'agents-execution',
			[expect.objectContaining({ model: 'test/model', output: 5 })],
			expect.any(String),
			'self_healing',
		);
		expect(options.onComplete).toHaveBeenCalledWith(
			expect.objectContaining({ usage: expect.objectContaining({ turns: 2 }) }),
			controller.signal,
		);
	});

	it('settles a hosted report with final usage', async () => {
		const handle = await prepare();
		expect(handle.input).toBe(`Investigate the failed execution using the execution tools.

Triggering workflow: "Captured workflow" (workflow)
Failed execution: 123
You can change only the triggering workflow.`);
		expect(handle.runOptions).toMatchObject({ recoverUsageOnAbort: true, maxIterations: 100 });
		expect(await handle.onCompletingBoundary?.()).toMatchObject({
			content: expect.stringContaining('submit_investigation'),
		});
		const agentOptions = vi.mocked(createSelfHealingAgent).mock.calls[0][0];
		expect(agentOptions.context.threadMemory).toBe(persistence.memory);
		agentOptions.submitInvestigation(validOutput);
		expect(
			agentOptions.submitInvestigation({ ...validOutput, summary: 'Duplicate' }),
		).toMatchObject({ accepted: false });
		expect(await handle.onCompletingBoundary?.()).toBeUndefined();
		handle.onChunk?.({ type: 'start-step' });
		handle.onChunk?.({ type: 'finish-step' });
		handle.onChunk?.({
			type: 'usage',
			model: 'test/model',
			usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 },
		});
		handle.onChunk?.({
			type: 'finish',
			finishReason: 'stop',
			model: 'test/model',
			usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
		});
		await handle.onSettled?.({ status: 'completed', executionId: 'agents-execution' });
		expect(options.onComplete).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				output: validOutput,
				finishReason: 'stop',
				usage: expect.objectContaining({ credits: 0.25, turns: 1 }),
			}),
			controller.signal,
		);
		expect(credits.claimRunUsage).toHaveBeenCalledWith(
			user,
			options.threadId,
			'agents-execution',
			[expect.objectContaining({ model: 'test/model', output: 5 })],
			'completed',
			'self_healing',
		);
	});

	it('names the triggering workflow and binds verification', async () => {
		verifyFirst(baseline.workflowId);
		const result = await runTurn();

		expect(result).toMatchObject({
			status: 'completed',
			finishReason: 'stop',
			output: validOutput,
		});
		expect(result.usage).toEqual({
			credits: 0.25,
			turns: null,
			durationSeconds: expect.any(Number),
		});
		expect(candidates.verify).toHaveBeenCalledWith(
			expect.objectContaining({
				workflowId: baseline.workflowId,
				filePath: triggeringFile,
				user,
				baseline,
				context: expect.objectContaining({ threadId: options.threadId, runId: options.runId }),
				abortSignal: controller.signal,
			}),
		);
		expect(createInstanceAiTraceContext).toHaveBeenCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining({
					self_healing: true,
					self_healing_workflow_id: baseline.workflowId,
					self_healing_execution_id: input.executionId,
					self_healing_project_id: baseline.projectId,
				}),
			}),
		);
		expect(credits.claimRunUsage).toHaveBeenCalledExactlyOnceWith(
			user,
			options.threadId,
			'sdk-run',
			[expect.objectContaining({ model: 'test/model', uncachedInput: 10, output: 5 })],
			'completed',
			'self_healing',
		);
		expect(createSelfHealingAgent).toHaveBeenCalledWith(
			expect.objectContaining({
				context: expect.objectContaining({ threadId: options.threadId, runId: options.runId }),
				modelFetch,
				maxOutputTokens: 20_000,
				requestLabels: true,
			}),
		);
	});

	it('applies parameter redaction to reads of the captured baseline', async () => {
		const context = mock<InstanceAiContext>();
		adapter.createContext.mockReturnValueOnce(context);
		aiUsage.isParameterValueSharingAllowed.mockResolvedValue(false);
		await runTurn();
		const workflow = await context.workflowService.getAsWorkflowJSON(baseline.workflowId);
		expect(JSON.stringify(workflow)).not.toContain('original value');
		expect(workflow.nodes).toEqual([expect.objectContaining({ id: 'node-id' })]);
	});

	it('waits for result storage with final usage and the original candidate context', async () => {
		submission = {
			...validOutput,
			outcome: 'fix_ready',
			candidateWorkflowIds: [baseline.workflowId],
		};
		const entered = createDeferredPromise();
		const persisted = createDeferredPromise();
		const currentUser = mock<User>({ id: user.id });
		const candidate: CandidateWorkflowResult = {
			success: true,
			workflow: baseline.original,
			warnings: [],
			credentialResolution: {
				mockedNodeNames: [],
				mockedCredentialTypes: [],
				mockedCredentialsByNode: {},
				heldForNewCredentialTypes: [],
				resolvedCredentialsByNode: {},
			},
		};
		candidates.compile.mockResolvedValue(candidate);
		verifyFirst(baseline.workflowId);
		options.onComplete = vi.fn(async (result) => {
			expect(result.usage).toMatchObject({ credits: 0.25 });
			suggestions.requireEditor.mockResolvedValueOnce(currentUser);
			expect(await result.candidates?.[0].compile()).toEqual(candidate);
			entered.resolve();
			await persisted.promise;
		});
		const settled = vi.fn();
		const pending = runTurn().then(settled);
		await entered.promise;
		expect(settled).not.toHaveBeenCalled();
		expect(candidates.compile).toHaveBeenCalledWith(
			expect.objectContaining({
				baseline,
				filePath: triggeringFile,
				context: expect.objectContaining({ workspace: expect.anything() }),
			}),
			currentUser,
		);
		persisted.resolve();
		await pending;
		expect(options.onComplete).toHaveBeenCalledTimes(1);
		expect(settled).toHaveBeenCalledTimes(1);
	});
	it('propagates result storage failures', async () => {
		options.onComplete = vi.fn().mockRejectedValue(new Error('Storage unavailable'));
		await expect(runTurn()).rejects.toThrow('Storage unavailable');
	});
	it('reports cancellation before acceptance when accounting outlasts the run', async () => {
		credits.claimRunUsage.mockImplementationOnce(async () => {
			controller.abort('service_shutdown');
			return 0.25;
		});
		options.getAbortReason = () => 'service_shutdown';
		options.onComplete = vi.fn();

		const result = await runTurn();

		expect(result).toMatchObject({
			status: 'cancelled',
			reason: 'service_shutdown',
			usage: { credits: 0.25 },
		});
		expect(result.output).toBeUndefined();
		expect(result.candidates).toBeUndefined();
		expect(result.finishReason).toBeUndefined();
		expect(options.onComplete).toHaveBeenCalledExactlyOnceWith(result, controller.signal);
	});

	it('keeps a committed result completed when cancellation arrives during commit', async () => {
		options.onComplete = vi.fn(async () => {
			// The transaction has accepted the result and its commit succeeds.
			controller.abort('service_shutdown');
		});
		const result = await runTurn();
		expect(result).toMatchObject({ status: 'completed', output: validOutput });
	});

	it('keeps cancellation that occurs while accepting output in the run lifecycle', async () => {
		options.onComplete = vi.fn(async (_result, signal) => {
			controller.abort(new Error('Run cancelled'));
			signal.throwIfAborted();
		});
		await expect(runTurn()).rejects.toThrow('Run cancelled');
		const finished = completedResult();
		expect(finished).toMatchObject({ status: 'cancelled', reason: 'shutdown' });
		expect(finished).not.toHaveProperty('output');
		expect(finished).not.toHaveProperty('candidates');
		expect(finished.finishReason).toBeUndefined();
	});

	it('claims measured work without a submission', async () => {
		submission = undefined;
		const result = await runTurn();
		expect(result.output).toBeUndefined();
		expect(result.validationError).toContain('submit_investigation');
		expect(result.usage).toMatchObject({ credits: 0.25 });
	});

	it.each(['could_not_fix', 'needs_you'] as const)(
		'omits the candidate when %s has no candidate file',
		async (outcome) => {
			const output = {
				outcome,
				summary: 'The investigation needs follow-up.',
				report: 'No candidate is ready.',
				candidateWorkflowIds: [],
			};
			submission = output;
			const result = await runTurn();

			expect(result.output).toEqual(output);
			expect(result.candidates).toBeUndefined();
		},
	);

	it('returns the explicit partial candidate from needs_you output', async () => {
		submission = { ...validOutput, candidateWorkflowIds: [baseline.workflowId] };
		verifyFirst(baseline.workflowId);
		const result = await runTurn();

		expect(result.candidates).toHaveLength(1);
		await result.candidates?.[0].compile();
		expect(candidates.compile).toHaveBeenCalledWith(
			expect.objectContaining({ filePath: triggeringFile }),
			user,
		);
	});

	it('preserves valid output when accounting throws', async () => {
		const failure = new Error('Accounting unavailable');
		credits.claimRunUsage.mockRejectedValueOnce(failure);
		const result = await runTurn();
		expect(result.output).toEqual(validOutput);
		expect(result.usage).toMatchObject({ credits: null });
		expect(credits.claimRunUsage).toHaveBeenCalledTimes(1);
	});

	it('keeps credit usage unknown when the claim returns no delta', async () => {
		usage = undefined;
		credits.claimRunUsage.mockResolvedValueOnce(undefined);
		const result = await runTurn();
		expect(result.usage).toMatchObject({
			credits: null,
			turns: null,
		});
	});

	it.each(['completed', 'cancelled', 'errored'] as const)(
		'returns token usage and delegates accounting for a %s direct-provider run',
		async (status) => {
			models.isProxyEnabled.mockReturnValue(false);
			credits.claimRunUsage.mockResolvedValueOnce(undefined);
			outcome.status = status;
			stepCount = 4;

			const result = await runTurn();

			expect(result.usage).toEqual({
				promptTokens: 10,
				completionTokens: 5,
				totalTokens: 15,
				turns: 4,
				durationSeconds: expect.any(Number),
			});
			expect(credits.claimRunUsage).toHaveBeenCalledExactlyOnceWith(
				user,
				options.threadId,
				'sdk-run',
				[expect.objectContaining({ model: 'test/model', uncachedInput: 10, output: 5 })],
				status,
				'self_healing',
			);
		},
	);

	it.each([null, 0])('preserves token measurements of %s', async (tokens) => {
		models.isProxyEnabled.mockReturnValue(false);
		usage =
			tokens === null
				? undefined
				: { promptTokens: tokens, completionTokens: tokens, totalTokens: tokens };

		const result = await runTurn();

		expect(result.usage).toMatchObject({
			promptTokens: tokens,
			completionTokens: tokens,
			totalTokens: tokens,
		});
	});

	it.each([true, false])(
		'retains the initial usage shape when setup fails (proxy=%s)',
		async (proxyEnabled) => {
			models.isProxyEnabled.mockReturnValue(proxyEnabled);
			suggestions.requireCurrentBaseline.mockImplementationOnce(async () => {
				models.isProxyEnabled.mockReturnValue(!proxyEnabled);
				throw new Error('Setup failed');
			});
			credits.claimRunUsage.mockResolvedValueOnce(undefined);

			await expect(prepare()).rejects.toThrow('Setup failed');
			const result = completedResult();

			expect(result.status).toBe('errored');
			expect(result.usage).toEqual({
				...(proxyEnabled
					? { credits: null }
					: {
							promptTokens: null,
							completionTokens: null,
							totalTokens: null,
						}),
				turns: null,
				durationSeconds: expect.any(Number),
			});
		},
	);

	it('uses the observed runtime turn count', async () => {
		stepCount = 4;
		const result = await runTurn();
		expect(result.usage.turns).toBe(4);
	});

	it('preserves completion and closes both traces when diagnostics fail', async () => {
		const tracing = mock<InstanceAiTraceContext>({
			actorRun: mock<InstanceAiTraceContext['actorRun']>({ endTime: undefined }),
			rootRun: mock<InstanceAiTraceContext['rootRun']>({ endTime: undefined, traceId: 'trace' }),
		});
		tracing.finishRun
			.mockRejectedValueOnce(new Error('Trace unavailable'))
			.mockResolvedValue(undefined);
		vi.mocked(createInstanceAiTraceContext).mockResolvedValueOnce(tracing);
		const result = await runTurn();
		expect(result.output).toEqual(validOutput);
		expect(tracing.finishRun).toHaveBeenCalledTimes(2);
		expect(tracing.finishRun).toHaveBeenCalledWith(
			tracing.rootRun,
			expect.objectContaining({ metadata: { final_status: 'completed', model_id: 'test/model' } }),
		);
		expect(credits.claimRunUsage).toHaveBeenCalledTimes(1);
	});

	it('claims usage after cancellation', async () => {
		outcome.status = 'cancelled';
		finishReason = 'other';
		const result = await runTurn();
		expect(result).toMatchObject({
			status: 'cancelled',
			reason: 'shutdown',
			usage: { credits: 0.25 },
		});
		expect(result.output).toBeUndefined();
		expect(result.candidates).toBeUndefined();
		expect(result.finishReason).toBeUndefined();
		expect(result.validationError).toBeUndefined();
		expect(credits.claimRunUsage).toHaveBeenCalledExactlyOnceWith(
			user,
			options.threadId,
			'sdk-run',
			[expect.objectContaining({ model: 'test/model', uncachedInput: 10, output: 5 })],
			'cancelled',
			'self_healing',
		);
	});

	it('retains output and credits when the iteration cap is reached', async () => {
		finishReason = 'max-iterations';
		const result = await runTurn();
		expect(result.finishReason).toBe('max-iterations');
		expect(result.output).toEqual(validOutput);
		expect(result.usage).toMatchObject({ credits: 0.25 });
	});

	it('reports unexpected suspension without creating a confirmation', async () => {
		outcome.status = 'suspended';
		submission = undefined;
		const result = await runTurn();
		expect(result).toMatchObject({ status: 'suspended', reason: 'unexpected_suspension' });
		expect(result.candidates).toBeUndefined();
	});

	it('stops after setup cancellation', async () => {
		vi.mocked(options.getWorkspace).mockImplementationOnce(async () => {
			controller.abort(new Error('Setup cancelled'));
			return workspace;
		});
		await expect(prepare()).rejects.toThrow('Setup cancelled');
		const result = completedResult();
		expect(result).toMatchObject({ status: 'cancelled', reason: 'shutdown' });
		expect(createSelfHealingAgent).not.toHaveBeenCalled();
		expect(errorReporter.error).not.toHaveBeenCalled();
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('reports a stream error once with self-healing context', async () => {
		const failure = new Error('Request failed: https://example.test/path?signature=private-value');
		outcome = { status: 'errored', error: failure };

		const result = await runTurn();

		expect(result.status).toBe('errored');
		expect(errorReporter.error).toHaveBeenCalledExactlyOnceWith(
			failure,
			expect.objectContaining({
				tags: expect.objectContaining({
					component: 'instance-ai-self-healing',
					role: 'self-healing',
					threadId: options.threadId,
					runId: options.runId,
				}),
			}),
		);
		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(result.reason).toBe('Request failed: https://example.test/path');
	});
	it('uses the host run ID for failures before an execution starts', async () => {
		const failure = new Error('Connection closed');
		outcome = { status: 'errored', error: failure };
		usage = undefined;
		submission = undefined;
		credits.claimRunUsage.mockResolvedValueOnce(undefined);

		const result = await runTurn();

		expect(result).toMatchObject({
			status: 'errored',
			error: failure,
			usage: { credits: null, turns: null },
		});
		expect(result.output).toBeUndefined();
		expect(result.candidates).toBeUndefined();
		expect(credits.claimRunUsage).toHaveBeenCalledExactlyOnceWith(
			user,
			options.threadId,
			options.runId,
			[],
			'errored',
			'self_healing',
		);
		expect(options.onComplete).toHaveBeenCalledExactlyOnceWith(result, controller.signal);
	});

	it('returns setup errors without inventing an investigation outcome', async () => {
		models.resolveAgentModelConfig.mockRejectedValueOnce(new Error('Model unavailable'));
		await expect(prepare()).rejects.toThrow('Model unavailable');
		const result = completedResult();
		expect(result.status).toBe('errored');
		expect(result.output).toBeUndefined();
	});

	it('reports transport errors during agent setup as setup failures', async () => {
		vi.mocked(createSelfHealingAgent).mockRejectedValueOnce(
			Object.assign(new TypeError('terminated'), {
				cause: Object.assign(new Error('closed'), { code: 'ECONNRESET' }),
			}),
		);
		await expect(prepare()).rejects.toThrow('terminated');
		expect(errorReporter.error).toHaveBeenCalledTimes(1);
	});

	it('reads the captured target graph and delegates other workflow reads to the adapter', async () => {
		const otherWorkflow = { name: 'Sub-workflow', nodes: [] };
		const context = mock<InstanceAiContext>({
			workflowService: {
				get: vi.fn().mockResolvedValue({ name: 'Later edit', versionId: 'v2', nodes: [] }),
				getAsWorkflowJSON: vi.fn().mockResolvedValue(otherWorkflow),
				getVersion: vi.fn().mockResolvedValue({ versionId: 'v1', nodes: [] }),
			},
		});
		const originalService = context.workflowService;
		adapter.createContext.mockReturnValueOnce(context);
		await runTurn();
		expect(await context.workflowService.get('workflow')).toMatchObject({
			name: baseline.original.name,
			versionId: 'v1',
			nodes: baseline.original.nodes,
		});
		expect(await context.workflowService.getAsWorkflowJSON('workflow')).toMatchObject({
			name: baseline.original.name,
			nodes: [expect.objectContaining({ id: 'node-id', parameters: { value: 'original value' } })],
		});
		expect(await context.workflowService.get('another-workflow')).toMatchObject({
			name: 'Later edit',
			nodes: [],
		});
		expect(await context.workflowService.getAsWorkflowJSON('another-workflow', 'v2')).toBe(
			otherWorkflow,
		);
		expect(originalService.getAsWorkflowJSON).toHaveBeenCalledWith('another-workflow', 'v2');
		expect(await context.workflowService.getVersion?.('another-workflow', 'v2')).toEqual({
			versionId: 'v1',
			nodes: [],
		});
		expect(originalService.getVersion).toHaveBeenCalledWith('another-workflow', 'v2');
		expect(suggestions.requireEditor).not.toHaveBeenCalledWith(user.id, 'another-workflow');
		await expect(context.workflowService.getAsWorkflowJSON('workflow', 'v2')).rejects.toThrow(
			'baseline',
		);
		expect(await context.workflowService.getVersion?.('workflow', 'v1')).toMatchObject({
			nodes: baseline.original.nodes,
			connections: baseline.original.connections,
		});
		await expect(context.workflowService.getVersion?.('workflow', 'v2')).rejects.toThrow(
			'baseline',
		);
	});

	it.each(['get', 'getAsWorkflowJSON', 'getVersion'] as const)(
		'preserves adapter access rejection for other workflow reads through %s',
		async (method) => {
			const context = mock<InstanceAiContext>();
			const error = new ForbiddenError('Read access required');
			context.workflowService[method] = vi.fn().mockRejectedValue(error);
			adapter.createContext.mockReturnValueOnce(context);
			await runTurn();
			await expect(context.workflowService[method]?.('another-workflow', 'v2')).rejects.toBe(error);
		},
	);

	describe('sub-workflow admission', () => {
		const subBaseline = (workflowId: string, projectId = baseline.projectId) => ({
			...subWorkflow,
			workflowId,
			projectId,
			original: { ...subWorkflow.original, name: workflowId },
		});
		const live = { name: 'Live workflow', versionId: 'v2', nodes: [] };
		const run = async (runInput: SelfHealingRunInput) => {
			const context = mock<InstanceAiContext>({
				workflowService: {
					get: vi.fn().mockResolvedValue(live),
					getAsWorkflowJSON: vi.fn().mockResolvedValue(live),
					getVersion: vi.fn().mockResolvedValue(live),
				},
			});
			const original = context.workflowService;
			adapter.createContext.mockReturnValueOnce(context);
			await runTurn(runInput);
			const assertWritable = async (id: string) =>
				await context.assertInThreadProject?.({ kind: 'workflow', id });
			return { workflows: context.workflowService, original, assertWritable };
		};
		const refusal = (reason: string) =>
			expect.objectContaining({
				message: expect.stringContaining(reason),
				cause: expect.any(OutsideThreadProjectError),
			});

		it('admits a called sub-workflow on its first current read and serves its baseline', async () => {
			const { workflows, assertWritable } = await run(subWorkflowInput);

			const [detail, json] = await Promise.all([
				workflows.get(subWorkflow.workflowId),
				workflows.getAsWorkflowJSON(subWorkflow.workflowId),
			]);

			expect(detail).toMatchObject({ name: 'Captured sub-workflow', versionId: 'v1' });
			expect(json).toMatchObject({
				id: subWorkflow.workflowId,
				nodes: [expect.objectContaining({ id: 'sub-node-id' })],
			});
			expect(await workflows.get(subWorkflow.workflowId)).toEqual(detail);
			expect(dependencies.isCalledBy).toHaveBeenCalledExactlyOnceWith(
				subWorkflow.workflowId,
				['v1'],
				{},
			);
			expect(suggestions.getPendingResultId).toHaveBeenCalledWith(subWorkflow.workflowId);
			expect(configurations.canActOn).toHaveBeenCalledWith(user, subWorkflow.workflowId);
			expect(configurations.hasReviewerWhoCanEditAll).toHaveBeenCalledExactlyOnceWith(
				{ id: input.configurationId, projectId: baseline.projectId },
				[baseline.workflowId, subWorkflow.workflowId],
			);
			expect(suggestions.captureBaseline).toHaveBeenCalledExactlyOnceWith(
				subWorkflow.workflowId,
				user.id,
			);
			await expect(assertWritable(baseline.workflowId)).resolves.toBeUndefined();
			await expect(assertWritable(subWorkflow.workflowId)).resolves.toBeUndefined();
		});

		it('does not admit sub-workflows when the setting is off', async () => {
			const { workflows, assertWritable } = await run(input);

			expect(await workflows.get(subWorkflow.workflowId)).toBe(live);
			await expect(assertWritable(subWorkflow.workflowId)).rejects.toEqual(
				refusal('only the triggering workflow'),
			);
			expect(dependencies.isCalledBy).not.toHaveBeenCalled();
			expect(suggestions.captureBaseline).not.toHaveBeenCalled();
		});

		it('does not admit a workflow from a historical version read', async () => {
			const { workflows, original } = await run(subWorkflowInput);

			expect(await workflows.getAsWorkflowJSON(subWorkflow.workflowId, 'v1')).toBe(live);
			expect(await workflows.getVersion?.(subWorkflow.workflowId, 'v1')).toBe(live);
			expect(original.getAsWorkflowJSON).toHaveBeenCalledWith(subWorkflow.workflowId, 'v1');
			expect(suggestions.captureBaseline).not.toHaveBeenCalled();
		});

		it.each([
			[
				'is not called by a target',
				() => dependencies.isCalledBy.mockResolvedValue(false),
				'No published version',
			],
			[
				'has a pending suggestion',
				() => suggestions.getPendingResultId.mockResolvedValue('pending-result'),
				'pending suggestion',
			],
			[
				'lacks actor access',
				() => configurations.canActOn.mockResolvedValue(false),
				'read its executions',
			],
			[
				'has no reviewer for the group',
				() => configurations.hasReviewerWhoCanEditAll.mockResolvedValue(false),
				'No reviewer',
			],
			[
				'has unpublished changes',
				() => suggestions.captureBaseline.mockRejectedValue(new ConflictError('Unpublished')),
				'Unpublished',
			],
			[
				'is not editable',
				() => suggestions.captureBaseline.mockRejectedValue(new ForbiddenError('No access')),
				'No access',
			],
			[
				'is in another project',
				() => suggestions.captureBaseline.mockResolvedValue(subBaseline('sub-workflow', 'other')),
				'different project',
			],
		])('keeps a workflow that %s read-only', async (_label, arrange, reason) => {
			arrange();
			const { workflows, assertWritable } = await run(subWorkflowInput);

			expect(await workflows.get(subWorkflow.workflowId)).toBe(live);
			await expect(assertWritable(subWorkflow.workflowId)).rejects.toEqual(refusal(reason));
		});

		it('admits a nested sub-workflow that was read before its caller', async () => {
			dependencies.isCalledBy.mockImplementation(
				async (workflowId, versionIds) => workflowId === 'child' || versionIds.length > 1,
			);
			suggestions.captureBaseline.mockImplementation(async (workflowId) => subBaseline(workflowId));
			const { workflows } = await run(subWorkflowInput);

			expect(await workflows.get('grandchild')).toBe(live);
			expect(await workflows.get('child')).toMatchObject({ name: 'child' });
			expect(await workflows.get('grandchild')).toMatchObject({ name: 'grandchild' });
		});

		it('limits the number of admitted sub-workflows under concurrent reads', async () => {
			const ids = Array.from({ length: 11 }, (_, index) => `${index}`);
			dependencies.isCalledBy.mockResolvedValue(true);
			suggestions.captureBaseline.mockImplementation(async (workflowId) => subBaseline(workflowId));
			const { workflows } = await run(subWorkflowInput);

			const reads = await Promise.all(ids.map(async (id) => await workflows.get(id)));

			expect(reads.filter(({ name }) => name === live.name)).toHaveLength(1);
			expect(suggestions.captureBaseline).toHaveBeenCalledTimes(10);
		});

		it('stops admission after cancellation', async () => {
			const { workflows } = await run(subWorkflowInput);
			controller.abort();

			await expect(workflows.get(subWorkflow.workflowId)).rejects.toThrow();
			expect(suggestions.captureBaseline).not.toHaveBeenCalled();
		});
	});

	it('verifies a candidate against the baseline of its workflow and rejects other workflows', async () => {
		let unknown: unknown;
		vi.mocked(createSelfHealingAgent).mockImplementationOnce(async ({ verifyCandidate }) => {
			unknown = await verifyCandidate({ workflowId: 'other-workflow', filePath: subWorkflowFile });
			await verifyCandidate({ workflowId: subWorkflow.workflowId, filePath: subWorkflowFile });
			return mock<Awaited<ReturnType<typeof createSelfHealingAgent>>>();
		});

		await runTurn(subWorkflowInput);

		expect(candidates.verify).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ filePath: subWorkflowFile, baseline: subWorkflow }),
		);
		expect(unknown).toMatchObject({
			filePath: subWorkflowFile,
			validation: {
				success: false,
				errors: [expect.stringContaining('cannot change this workflow. No published version')],
			},
			verification: { status: 'not_run' },
		});
	});

	it('returns a candidate for each verified workflow', async () => {
		submission = {
			...validOutput,
			candidateWorkflowIds: [subWorkflow.workflowId, baseline.workflowId, subWorkflow.workflowId],
		};
		verifyFirst(baseline.workflowId, subWorkflow.workflowId);

		const result = await runTurn(subWorkflowInput);

		expect(result.candidates?.map(({ baseline }) => baseline)).toEqual([subWorkflow, baseline]);
		await result.candidates?.[0].compile();
		expect(candidates.compile).toHaveBeenCalledWith(
			expect.objectContaining({ filePath: subWorkflowFile, baseline: subWorkflow }),
			user,
		);
	});

	it.each([
		[['other-workflow']],
		[[baseline.workflowId, 'other-workflow']],
		[[subWorkflow.workflowId]],
	])('returns no candidates when the output names %j', async (candidateWorkflowIds) => {
		submission = { ...validOutput, candidateWorkflowIds };
		verifyFirst(baseline.workflowId);

		const result = await runTurn(subWorkflowInput);

		expect(result.output).toBeUndefined();
		expect(result.candidates).toBeUndefined();
	});

	it('does not return a candidate whose verification failed', async () => {
		submission = { ...validOutput, candidateWorkflowIds: [baseline.workflowId] };
		candidates.verify.mockResolvedValue({
			filePath: triggeringFile,
			validation: { success: false, reason: 'candidate_invalid', errors: ['Invalid'] },
			verification: { status: 'not_run' },
		} as never);
		verifyFirst(baseline.workflowId);

		const result = await runTurn();

		expect(result.candidates).toBeUndefined();
	});

	it.each([
		['disabled actor', { ...input, user: mock<User>({ id: 'actor', disabled: true }) }],
		['mismatched actor', { ...input, user: mock<User>({ id: 'someone-else' }) }],
	])('rejects %s before model work', async (_label, invalid) => {
		await expect(prepare(invalid)).rejects.toThrow(ForbiddenError);
		expect(completedResult().status).toBe('errored');
		expect(models.resolveAgentModelConfig).not.toHaveBeenCalled();
	});

	it('rejects lost edit access, baseline changes, and invalid execution input', async () => {
		suggestions.requireCurrentBaseline.mockRejectedValueOnce(new Error('No edit access'));
		await expect(prepare()).rejects.toThrow('No edit access');
		suggestions.requireCurrentBaseline.mockRejectedValueOnce(new Error('Stale baseline'));
		await expect(prepare()).rejects.toThrow('Stale baseline');
		executions.validateReference.mockRejectedValueOnce(new Error('Invalid execution input'));
		await expect(prepare()).rejects.toThrow('Invalid execution input');
		expect(options.onComplete).toHaveBeenLastCalledWith(
			expect.objectContaining({ status: 'errored', reason: 'Invalid execution input' }),
			controller.signal,
		);
		expect(models.resolveAgentModelConfig).not.toHaveBeenCalled();
	});
	it('uses the existing execution adapter for investigation reads', async () => {
		const executionService = mock<InstanceAiContext['executionService']>();
		const context = mock<InstanceAiContext>({ executionService });
		adapter.createContext.mockReturnValueOnce(context);
		await runTurn();
		const { context: agentContext } = vi.mocked(createSelfHealingAgent).mock.calls[0][0];

		await agentContext.executionService.list({ workflowId: 'related-workflow' });
		await agentContext.executionService.getResult('related-execution');
		expect(executionService.list).toHaveBeenCalledExactlyOnceWith({
			workflowId: 'related-workflow',
		});
		expect(executionService.getResult).toHaveBeenCalledExactlyOnceWith('related-execution');
		// Only the original failed execution needs to match the investigation baseline.
		expect(executions.validateReference).toHaveBeenCalledExactlyOnceWith(
			user,
			baseline.workflowId,
			input.executionId,
		);
	});
});
