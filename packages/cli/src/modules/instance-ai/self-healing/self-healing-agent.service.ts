import { createScopedWorkspace, type ExecutionOptions, type Workspace } from '@n8n/agents';
import { getWorkspaceRoot } from '@n8n/agents/sandbox';
import { applyBranchReadOnlyOverrides, type WorkflowSuggestionBaseline } from '@n8n/api-types';
import { getN8nVersion, Logger } from '@n8n/backend-common';
import { InstanceWriteAccessService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { WorkflowDependencyRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import {
	createInstanceAiTraceContext,
	createSelfHealingAgent,
	getSelfHealingResourceId,
	orchestratorAgentId,
	SELF_HEALING_PROFILE_VERSION,
	streamAgentRun,
	MAX_STEPS,
	OutsideThreadProjectError,
	type HelperUsageHook,
	type InstanceAiContext,
	type InstanceAiTraceContext,
	type ModelConfig,
	type SelfHealingOutput,
	modelConfigId,
	releaseTraceClient,
	tokenUsageToBuilderUsageItems,
	type RunTokenUsage,
	type CreateSelfHealingAgentOptions,
	type SelfHealingThreadMetadata,
	type ServiceProxyConfig,
	type StreamRunResult,
} from '@n8n/instance-ai';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { sanitizeErrorDetail } from '@n8n/utils/redaction/sanitize-error-detail';
import { nanoid } from 'nanoid';

import type { SystemAgentTurnHandle } from '@/modules/agents/system-agents/system-agent.types';
import { WORKFLOW_SDK_VERSION } from '@/constants';
import type { ProxyTokenManager } from '@/services/proxy-token-manager';
import { AiUsageService } from '@/services/ai-usage.service';
import { modelStreamStallOptions } from '@/utils/model-stream-stall-options';

import { InProcessEventBus } from '../event-bus/in-process-event-bus';
import { InstanceAiAdapterService } from '../instance-ai.adapter.service';
import { InstanceAiCreditService } from '../instance-ai-credit.service';
import { InstanceAiErrorReporterService } from '../instance-ai-error-reporter.service';
import { InstanceAiModelService } from '../instance-ai-model.service';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';
import type { InstanceAiSandboxService } from '../sandbox/instance-ai-sandbox.service';
import { TypeORMAgentMemory } from '../storage/typeorm-agent-memory';
import type { InstanceAiTracingService } from '../tracing/instance-ai-tracing.service';
import { WorkflowSuggestionService } from '../workflow-suggestions/workflow-suggestion.service';
import { toWorkflowJSON } from '../workflow-json';
import { SelfHealingExecutionReferenceService } from './self-healing-execution-reference.service';
import { SelfHealingCandidateService } from './self-healing-candidate.service';
import type {
	SelfHealingRunInput,
	SelfHealingRunLifecycle,
	SelfHealingRunResult,
} from './self-healing-run';
import { SelfHealingConfigurationService } from './self-healing-configuration.service';

type HostedPersistence = NonNullable<CreateSelfHealingAgentOptions['persistence']>;
type RunFacts = Pick<
	StreamRunResult,
	'status' | 'error' | 'usage' | 'finishReason' | 'stepCount'
> & { agentRunId?: string };
type Targets = Map<string, WorkflowSuggestionBaseline>;
type Admission = { baseline: WorkflowSuggestionBaseline } | { refusal: string };
type CandidateFile = { baseline: WorkflowSuggestionBaseline; filePath: string };

type ProxyRunConfig = {
	searchProxyConfig?: ServiceProxyConfig;
	tracingProxyConfig?: ServiceProxyConfig;
	tokenManager?: ProxyTokenManager;
	proxyBaseUrl?: string;
};

export type SelfHealingRunOptions = {
	threadId: string;
	runId: string;
	messageGroupId?: string;
	signal: AbortSignal;
	sandbox: Pick<InstanceAiSandboxService, 'getOrCreateWorkspace' | 'destroySandbox'>;
	tracing: Pick<
		InstanceAiTracingService,
		'registerTraceContext' | 'finalizeRunTracing' | 'finalizeMessageTraceRoot'
	>;
	createProxyRunConfig: () => Promise<ProxyRunConfig>;
	assertCreditsAvailable: () => Promise<void>;
	onActivity: () => void;
	onFinalizing: () => void;
	onComplete: SelfHealingRunLifecycle['onComplete'];
	getAbortReason: () => string;
	onFinish: (
		result: Pick<SelfHealingRunResult, 'status' | 'reason' | 'finishReason'>,
		modelId?: ModelConfig,
		stream?: StreamRunResult,
	) => void;
};

type HostedOptions = Pick<
	SelfHealingRunOptions,
	| 'threadId'
	| 'runId'
	| 'signal'
	| 'createProxyRunConfig'
	| 'assertCreditsAvailable'
	| 'onComplete'
	| 'getAbortReason'
> & {
	getWorkspace: (context: InstanceAiContext) => Promise<Workspace | undefined>;
};
type TurnOptions = HostedOptions | SelfHealingRunOptions;

const MAX_SUB_WORKFLOW_TARGETS = 10;
const INVESTIGATION_MESSAGE = 'Investigate the failed execution using the execution tools.';

@Service()
export class SelfHealingAgentService {
	constructor(
		private readonly config: GlobalConfig,
		private readonly logger: Logger,
		private readonly suggestions: WorkflowSuggestionService,
		private readonly executions: SelfHealingExecutionReferenceService,
		private readonly memory: TypeORMAgentMemory,
		private readonly adapter: InstanceAiAdapterService,
		private readonly models: InstanceAiModelService,
		private readonly settings: InstanceAiSettingsService,
		private readonly writeAccess: InstanceWriteAccessService,
		private readonly aiUsage: AiUsageService,
		private readonly credits: InstanceAiCreditService,
		private readonly events: InProcessEventBus,
		private readonly candidates: SelfHealingCandidateService,
		private readonly errorReporter: InstanceAiErrorReporterService,
		private readonly configurations: SelfHealingConfigurationService,
		private readonly dependencies: WorkflowDependencyRepository,
	) {}

	assertEnabled(): void {
		if (!this.config.instanceAi.workflowSuggestionsEnabled) {
			throw new BadRequestError('Self-healing investigations are disabled.');
		}
	}

	async execute(
		input: SelfHealingRunInput,
		options: SelfHealingRunOptions,
	): Promise<SelfHealingRunResult> {
		const prepared = await this.prepare(input, options);
		if (prepared.failure) return prepared.failure;
		let stream: StreamRunResult;
		try {
			stream = await this.streamLegacy(prepared, options);
		} catch (error) {
			return await prepared.settle({ status: 'errored', error });
		}
		return await prepared.settle(stream, stream);
	}

	async prepareHostedTurn(
		input: SelfHealingRunInput,
		options: HostedOptions,
		persistence: HostedPersistence,
	): Promise<SystemAgentTurnHandle> {
		const prepared = await this.prepare(input, options, persistence);
		if (prepared.failure) throw prepared.failure.error;
		const { agent, message, tracing, runOptions } = prepared;
		let steps = 0;
		let usage: RunTokenUsage | undefined;
		let finishReason: StreamRunResult['finishReason'];
		return {
			agent,
			input: message,
			runOptions,
			...(tracing
				? {
						withTurnContext: async <T>(run: () => Promise<T>) =>
							await tracing.withActiveSpan(tracing.actorRun, run),
					}
				: {}),
			onCompletingBoundary: async () => prepared.reminder(),
			onChunk: (chunk) => {
				if (chunk.type === 'start-step') steps++;
				if (chunk.type !== 'finish' && chunk.type !== 'usage') return;
				if (chunk.type === 'finish') finishReason = chunk.finishReason;
				// The SDK reports cumulative usage. Keep the last snapshot if the stream stops early.
				if (!chunk.usage) return;
				usage = {
					promptTokens: chunk.usage.promptTokens,
					completionTokens: chunk.usage.completionTokens,
					totalTokens: chunk.usage.totalTokens,
					costUsd: chunk.usage.cost ?? 0,
					usage: tokenUsageToBuilderUsageItems(
						chunk.model ?? modelConfigId(prepared.modelId) ?? 'unknown',
						chunk.usage,
					),
				};
			},
			onSettled: async ({ status, error, executionId }) => {
				await prepared.settle({
					status,
					error,
					agentRunId: executionId,
					finishReason,
					usage,
					stepCount: steps || undefined,
				});
			},
		};
	}

	private async prepare(
		input: SelfHealingRunInput,
		options: TurnOptions,
		persistence?: HostedPersistence,
	) {
		input = { ...input, baseline: structuredClone(input.baseline) };
		let user = input.user;

		const { baseline, executionId } = input;
		const { threadId, runId, signal } = options;
		const legacy = 'sandbox' in options ? options : undefined;
		const messageGroupId = legacy?.messageGroupId;
		const startedAt = Date.now();

		const metadata: SelfHealingThreadMetadata = {
			selfHealing: {
				backgroundUserId: user.id,
				projectId: baseline.projectId,
				workflowId: baseline.workflowId,
				executionId,
			},
			profileVersion: SELF_HEALING_PROFILE_VERSION,
		};
		const resourceId = getSelfHealingResourceId(user.id);
		const messageId = nanoid();

		let tracing: InstanceAiTraceContext | undefined;
		let modelId: ModelConfig | undefined;
		// Helpers do not await their claims, so the run collects them for its total.
		const helperClaims: Promise<number | undefined>[] = [];

		const result: SelfHealingRunResult = {
			threadId,
			runId,
			status: 'errored',
			usage: this.models.isProxyEnabled()
				? {
						credits: null,
						turns: null,
						durationSeconds: null,
					}
				: {
						promptTokens: null,
						completionTokens: null,
						totalTokens: null,
						turns: null,
						durationSeconds: null,
					},
		};

		let prepared: Awaited<ReturnType<SelfHealingAgentService['buildAgent']>> | undefined;
		const settle = async (facts: RunFacts, stream?: StreamRunResult) => {
			result.status = facts.status;
			result.error = facts.error;
			if (!stream && facts.error !== undefined)
				result.reason = sanitizeErrorDetail(getErrorMessage(facts.error), 1000);
			if (prepared && (stream || !legacy)) {
				const { context } = prepared;
				result.finishReason = facts.finishReason;
				result.usage.turns = facts.stepCount ?? null;
				const { output, files } = prepared.submission();
				if (output) result.output = output;
				else if (facts.status === 'completed')
					result.validationError = 'No report from submit_investigation.';
				if (files.length > 0) {
					result.candidates = files.map(({ baseline: target, filePath }) => ({
						baseline: target,
						compile: async () =>
							await this.candidates.compile(
								{ baseline: target, context, filePath, abortSignal: signal },
								await this.suggestions.requireEditor(target.backgroundUserId, target.workflowId),
							),
					}));
				}
				if (facts.status === 'suspended') {
					result.reason = 'unexpected_suspension';
				}
			}
			// Model work has stopped. The final charge must not cancel result persistence.
			legacy?.onFinalizing();
			result.usage.durationSeconds = (Date.now() - startedAt) / 1000;
			result.tokenUsage = facts.usage?.usage;

			if ('promptTokens' in result.usage) {
				result.usage.promptTokens = facts.usage?.promptTokens ?? null;
				result.usage.completionTokens = facts.usage?.completionTokens ?? null;
				result.usage.totalTokens = facts.usage?.totalTokens ?? null;
			}
			try {
				const credits = await this.credits.claimRunUsage(
					user,
					threadId,
					facts.agentRunId || runId,
					facts.usage?.usage ?? [],
					result.status,
					'self_healing',
				);
				// Claims never reject, so this waits for every helper claim of the run.
				const helperCredits = (await Promise.all(helperClaims)).reduce<number>(
					(sum, claimed) => sum + (claimed ?? 0),
					0,
				);
				if ('credits' in result.usage) {
					// A failed run claim keeps `null`, so a partial total never looks complete.
					result.usage.credits = credits === undefined ? null : credits + helperCredits;
				}
			} catch (error) {
				this.logger.warn('Could not claim self-healing usage.', {
					runId,
					error: getErrorMessage(error),
				});
			}
			if (signal.aborted || result.status === 'cancelled') {
				this.markResultCancelled(result, options.getAbortReason());
			}
			if (result.status === 'errored' && result.error !== undefined) {
				this.errorReporter.report(result.error, {
					component: 'instance-ai-self-healing',
					role: 'self-healing',
					threadId,
					runId,
					userId: user.id,
					projectId: baseline.projectId,
					tracing,
					providerStream: prepared !== undefined,
				});
			}

			try {
				await options.onComplete(result, signal);
			} catch (error) {
				if (signal.aborted && result.status !== 'cancelled') {
					this.markResultCancelled(result, options.getAbortReason());
				}
				throw error;
			} finally {
				// A successful completion has committed. A later abort cannot undo that result.
				try {
					await this.finish(result, stream, tracing, modelId, options);
				} finally {
					if (legacy)
						await legacy.sandbox
							.destroySandbox(threadId, 'thread_cleanup', user.id)
							.catch((error: unknown) => {
								this.logger.warn('Could not clear the self-healing workspace.', {
									runId,
									error: getErrorMessage(error),
								});
							});
				}
			}
			return result;
		};
		try {
			if (legacy) {
				await this.memory.saveThreadWithProject(
					{ id: threadId, resourceId, metadata },
					baseline.projectId,
				);

				this.events.publish(threadId, {
					type: 'run-start',
					runId,
					agentId: orchestratorAgentId(runId),
					userId: user.id,
					payload: { messageId, messageGroupId },
				});
			}
			user = await this.validateInput(input);
			signal.throwIfAborted();

			const targets: Targets = new Map([[baseline.workflowId, baseline]]);
			const environment = await this.prepareEnvironment(
				{ ...input, user },
				targets,
				options,
				async (report) => {
					const claim = this.credits.claimHelperUsage(
						user,
						threadId,
						runId,
						report,
						'self_healing',
					);
					helperClaims.push(claim);
					await claim;
				},
				persistence?.memory ?? this.memory,
			);
			modelId = environment.modelId;
			const { context, proxy, admit } = environment;

			tracing = await createInstanceAiTraceContext({
				threadId,
				runId,
				messageId,
				messageGroupId,
				userId: user.id,
				modelId,
				input: { message: INVESTIGATION_MESSAGE },
				metadata: {
					...metadata,
					self_healing: true,
					self_healing_workflow_id: baseline.workflowId,
					self_healing_execution_id: executionId,
					self_healing_project_id: baseline.projectId,
				},
				proxyConfig: proxy.tracingProxyConfig,
				n8nVersion: getN8nVersion(),
				workflowSdkVersion: WORKFLOW_SDK_VERSION,
			});
			if (tracing && legacy) {
				legacy.tracing.registerTraceContext(runId, threadId, tracing, messageGroupId);
			}
			context.tracing = tracing;

			signal.throwIfAborted();
			const workspace =
				'getWorkspace' in options
					? await options.getWorkspace(context)
					: (await options.sandbox.getOrCreateWorkspace(threadId, user, context))?.workspace;
			if (!workspace) throw new UnexpectedError('The self-healing workspace is unavailable.');
			const root = await getWorkspaceRoot(workspace);
			context.workspace = createScopedWorkspace(workspace, root);

			signal.throwIfAborted();
			prepared = await this.buildAgent({
				input: { ...input, user },
				options,
				context,
				modelId,
				persistence,
				admit,
			});

			return { ...prepared, settle, metadata, resourceId, tracing, modelId };
		} catch (error) {
			return { failure: await settle({ status: signal.aborted ? 'cancelled' : 'errored', error }) };
		}
	}

	private markResultCancelled(result: SelfHealingRunResult, reason: string): void {
		result.status = 'cancelled';
		result.reason = reason;
		delete result.output;
		delete result.candidates;
		delete result.finishReason;
		delete result.validationError;
	}

	private async validateInput({ user, baseline, executionId }: SelfHealingRunInput) {
		if (user.disabled || user.id !== baseline.backgroundUserId) {
			throw new ForbiddenError('The self-healing actor must match the workflow baseline.');
		}

		const actor = await this.suggestions.requireCurrentBaseline(baseline);
		await this.executions.validateReference(actor, baseline.workflowId, executionId);

		return actor;
	}

	private async admitSubWorkflow(
		{ user, configurationId, baseline: { projectId } }: SelfHealingRunInput,
		workflowId: string,
		targets: Targets,
		signal: AbortSignal,
	): Promise<Admission> {
		signal.throwIfAborted();
		const callerVersionIds = [...targets.values()].map(
			({ expectedBaseline }) => expectedBaseline.publishedVersionId,
		);
		if (targets.size > MAX_SUB_WORKFLOW_TARGETS) {
			return { refusal: 'This run has reached the maximum number of sub-workflows.' };
		}
		if (!(await this.dependencies.isCalledBy(workflowId, callerVersionIds, {}))) {
			return {
				refusal: 'No published version of a workflow that this run can change calls this workflow.',
			};
		}
		if (await this.suggestions.getPendingResultId(workflowId)) {
			return { refusal: 'This workflow already has a pending suggestion.' };
		}
		if (!(await this.configurations.canActOn(user, workflowId))) {
			return { refusal: 'The run user cannot change this workflow or read its executions.' };
		}
		if (
			!(await this.configurations.hasReviewerWhoCanEditAll({ id: configurationId, projectId }, [
				...targets.keys(),
				workflowId,
			]))
		) {
			return { refusal: 'No reviewer can edit this workflow and all other workflows of this run.' };
		}
		try {
			const target = await this.suggestions.captureBaseline(workflowId, user.id);
			signal.throwIfAborted();
			if (target.projectId !== projectId) {
				return { refusal: 'This workflow belongs to a different project.' };
			}
			targets.set(workflowId, target);
			return { baseline: target };
		} catch (error) {
			if (error instanceof ConflictError || error instanceof ForbiddenError) {
				return { refusal: error.message };
			}
			throw error;
		}
	}

	private async prepareEnvironment(
		input: SelfHealingRunInput,
		targets: Targets,
		options: TurnOptions,
		onHelperUsage: HelperUsageHook,
		threadMemory: InstanceAiContext['threadMemory'],
	) {
		const { user } = input;
		const { signal, runId, threadId } = options;

		await options.assertCreditsAvailable();
		signal.throwIfAborted();

		const proxy = await options.createProxyRunConfig();
		const proxyContext = { runId, threadId };
		const modelId =
			proxy.proxyBaseUrl && proxy.tokenManager
				? await this.models.resolveProxyModel(
						user,
						proxy.proxyBaseUrl,
						proxy.tokenManager,
						proxyContext,
					)
				: await this.models.resolveAgentModelConfig(user, proxyContext);
		const utilityModelId = await this.models.resolveUtilityModelConfig(user, modelId, {
			proxyBaseUrl: proxy.proxyBaseUrl,
			tokenManager: proxy.tokenManager,
			proxyContext,
		});

		const shareParameters = await this.aiUsage.isParameterValueSharingAllowed();
		const context = this.adapter.createContext(user, {
			threadId: options.threadId,
			projectId: input.baseline.projectId,
			searchProxyConfig: proxy.searchProxyConfig,
			modelId,
			utilityModelId,
			onHelperUsage,
			modelFetch: this.models.getModelFetch(),
			allowSendingParameterValues: shareParameters,
		});
		context.runId = options.runId;
		context.threadId = options.threadId;
		const permissions = this.settings.getPermissions();
		context.permissions = {
			...permissions,
			fetchUrl: permissions.fetchUrl === 'blocked' ? 'blocked' : 'always_allow',
			webSearch: permissions.webSearch === 'blocked' ? 'blocked' : 'always_allow',
		};
		context.branchReadOnly = this.writeAccess.isReadOnly();
		if (context.branchReadOnly) {
			context.permissions = applyBranchReadOnlyOverrides(context.permissions);
		}
		context.threadMemory = threadMemory;

		const admit = this.bindWorkflowReads(context, input, targets, shareParameters, signal);

		return { context, modelId, proxy, admit };
	}

	private bindWorkflowReads(
		context: InstanceAiContext,
		input: SelfHealingRunInput,
		targets: Targets,
		shareParameters: boolean,
		signal: AbortSignal,
	) {
		const { user } = input;
		const workflowService = context.workflowService;
		let queue: Promise<unknown> = Promise.resolve();
		const admit = async (workflowId: string): Promise<Admission> => {
			const baseline = targets.get(workflowId);
			if (baseline) return { baseline };
			if (!input.includeSubWorkflows) {
				return { refusal: 'This run can change only the triggering workflow.' };
			}
			const admission = queue.then(async (): Promise<Admission> => {
				const admitted = targets.get(workflowId);
				return admitted
					? { baseline: admitted }
					: await this.admitSubWorkflow(input, workflowId, targets, signal);
			});
			queue = admission.catch(() => undefined);
			return await admission;
		};

		const { assertInThreadProject } = context;
		context.assertInThreadProject = async (resource) => {
			await assertInThreadProject?.(resource);
			if (resource.kind !== 'workflow') return;
			const admission = await admit(resource.id);
			if ('refusal' in admission) {
				throw new UserError(admission.refusal, { cause: new OutsideThreadProjectError() });
			}
		};

		context.workflowService = {
			...workflowService,
			get: async (workflowId) => {
				const admission = await admit(workflowId);
				if ('refusal' in admission) return await workflowService.get(workflowId);
				const target = admission.baseline;
				await this.suggestions.requireEditor(user.id, workflowId);
				const detail = await workflowService.get(workflowId);

				return {
					...detail,
					name: target.original.name,
					connections: structuredClone(target.original.connections),
					settings: target.original.settings
						? { ...structuredClone(target.original.settings) }
						: undefined,
					versionId: target.expectedBaseline.savedVersionId,
					activeVersionId: target.expectedBaseline.publishedVersionId,
					checksum: target.expectedBaseline.checksum,
					nodes: target.original.nodes.map((node) => ({
						...structuredClone(node),
						parameters: shareParameters ? structuredClone(node.parameters) : undefined,
					})),
				};
			},

			getAsWorkflowJSON: async (workflowId, versionId) => {
				let target = targets.get(workflowId);
				if (!target && !versionId) {
					const admission = await admit(workflowId);
					if ('baseline' in admission) target = admission.baseline;
				}
				if (!target) return await workflowService.getAsWorkflowJSON(workflowId, versionId);
				await this.suggestions.requireEditor(user.id, workflowId);
				if (versionId && versionId !== target.expectedBaseline.publishedVersionId) {
					throw new ForbiddenError('Read the published baseline assigned to this investigation.');
				}

				return toWorkflowJSON(
					{ ...structuredClone(target.original), id: workflowId },
					{ redactParameters: !shareParameters },
				);
			},
			getVersion: async (workflowId, versionId) => {
				const target = targets.get(workflowId);
				if (target) {
					await this.suggestions.requireEditor(user.id, workflowId);
					if (versionId !== target.expectedBaseline.publishedVersionId) {
						throw new ForbiddenError('Read the published baseline assigned to this investigation.');
					}
				}
				const version = await workflowService.getVersion?.(workflowId, versionId);
				if (!version) throw new BadRequestError('The requested workflow version is unavailable.');
				if (!target) return version;
				return {
					...version,
					nodes: target.original.nodes.map((node) => ({
						...structuredClone(node),
						parameters: shareParameters ? structuredClone(node.parameters) : undefined,
					})),
					connections: structuredClone(target.original.connections),
				};
			},
		};

		return admit;
	}

	private async buildAgent({
		input,
		options,
		context,
		modelId,
		persistence,
		admit,
	}: {
		input: SelfHealingRunInput;
		options: TurnOptions;
		context: InstanceAiContext;
		modelId: ModelConfig;
		persistence?: HostedPersistence;
		admit: (workflowId: string) => Promise<Admission>;
	}) {
		const { user, baseline, executionId } = input;
		const { runId, threadId, signal } = options;

		const candidateFiles = new Map<string, CandidateFile>();
		let output: SelfHealingOutput | undefined;
		let files: CandidateFile[] = [];
		const agent = await createSelfHealingAgent({
			persistence,
			modelId,
			context,
			thinkingEnabled: this.config.instanceAi.thinkingEnabled,
			maxOutputTokens: this.config.instanceAi.maxOutputTokens,
			modelFetch: this.models.getLabeledModelFetch({ runId, threadId }),
			requestLabels: this.config.instanceAi.modelRequestLabels,
			abortSignal: signal,
			submitInvestigation: (report) => {
				if (output) return { accepted: false, error: 'Already submitted.' };
				const candidates: CandidateFile[] = [];
				for (const id of new Set(report.candidateWorkflowIds)) {
					const file = candidateFiles.get(id);
					if (!file)
						return {
							accepted: false,
							error:
								'Call verify_candidate successfully for each changed workflow before submission.',
						};
					candidates.push(file);
				}
				output = report;
				files = candidates;
				return { accepted: true };
			},
			verifyCandidate: async (args) => {
				signal.throwIfAborted();
				const admission = await admit(args.workflowId);
				if ('refusal' in admission) {
					return {
						filePath: args.filePath,
						validation: {
							success: false,
							errors: [
								`You cannot change this workflow. ${admission.refusal} Use its source only to understand the failure.`,
							],
						},
						verification: { status: 'not_run' },
					};
				}
				const target = admission.baseline;

				const result = await this.candidates.verify({
					...args,
					user,
					baseline: target,
					context,
					abortSignal: signal,
				});
				if (result.validation.success) {
					candidateFiles.set(target.workflowId, { baseline: target, filePath: args.filePath });
				}
				return result;
			},
		});
		const message =
			`${INVESTIGATION_MESSAGE}\n\nTriggering workflow: ${JSON.stringify(baseline.original.name)} ` +
			`(${baseline.workflowId})\nFailed execution: ${executionId}\n` +
			(input.includeSubWorkflows
				? 'You can change the triggering workflow and its sub-workflows.'
				: 'You can change only the triggering workflow.');

		signal.throwIfAborted();
		return {
			agent,
			message,
			context,
			submission: () => ({ output, files }),
			reminder: () =>
				output
					? undefined
					: {
							reason: 'self_healing_report',
							content:
								'Call submit_investigation now with your findings. A chat reply does not deliver the report.',
						},
			runOptions: {
				maxIterations: MAX_STEPS.ORCHESTRATOR,
				recoverUsageOnAbort: true,
				...modelStreamStallOptions(this.config.ai),
				providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
			},
		};
	}

	private async streamLegacy(
		prepared: Exclude<
			Awaited<ReturnType<SelfHealingAgentService['prepare']>>,
			{ failure: SelfHealingRunResult }
		>,
		options: SelfHealingRunOptions,
	) {
		const { agent, message, metadata, resourceId, tracing } = prepared;
		const { threadId, runId, signal } = options;
		let reminded = false;
		const onInputBoundary: ExecutionOptions['onInputBoundary'] = async ({
			completing,
			canContinue,
		}) => {
			if (!completing || !canContinue || reminded) return [];
			const instruction = prepared.reminder();
			if (!instruction) return [];
			reminded = true;
			return [
				{
					id: nanoid(),
					createdAt: new Date(),
					role: 'user',
					content: [
						{
							type: 'text',
							text: instruction.content,
						},
					],
				},
			];
		};
		const consume = async () => {
			return await streamAgentRun(
				agent,
				message,
				{
					...prepared.runOptions,
					onInputBoundary,
					abortSignal: signal,
					persistence: { resourceId, threadId, hostRunId: runId, hostMetadata: metadata },
				},
				{
					threadId,
					runId,
					agentId: orchestratorAgentId(runId),
					signal,
					eventBus: this.events,
					logger: this.logger,
					onActivity: options.onActivity,
				},
			);
		};

		return tracing ? await tracing.withActiveSpan(tracing.actorRun, consume) : await consume();
	}

	private async finish(
		result: SelfHealingRunResult,
		stream: StreamRunResult | undefined,
		tracing: InstanceAiTraceContext | undefined,
		modelId: ModelConfig | undefined,
		options: TurnOptions,
	): Promise<void> {
		try {
			if ('onFinish' in options) options.onFinish(result, modelId, stream);
		} catch (error) {
			this.logger.warn('Could not report self-healing completion.', {
				runId: result.runId,
				error: getErrorMessage(error),
			});
		}

		const finalization = {
			status:
				result.status === 'errored' || result.status === 'suspended' ? 'error' : result.status,
			reason: result.reason ?? result.finishReason,
			modelId,
			outputs: { output: result.output, validationError: result.validationError },
		} satisfies Parameters<InstanceAiTracingService['finalizeRunTracing']>[2];

		if (!('tracing' in options)) {
			if (!tracing) return;
			const metadata = { final_status: finalization.status, model_id: modelId };
			try {
				for (const run of [tracing.actorRun, tracing.rootRun]) {
					if (run.endTime) continue;
					await tracing
						.finishRun(run, {
							outputs: finalization.outputs,
							metadata,
							...(finalization.status === 'error' ? { error: finalization.reason } : {}),
						})
						.catch((error: unknown) => {
							this.logger.warn('Could not close a self-healing trace.', {
								runId: result.runId,
								error: getErrorMessage(error),
							});
						});
				}
			} finally {
				releaseTraceClient(tracing.rootRun.traceId);
			}
			return;
		}
		await options.tracing.finalizeRunTracing(result.runId, tracing, finalization);

		if (tracing) {
			await options.tracing.finalizeMessageTraceRoot(result.runId, tracing, finalization);
		}
	}
}
