import type { WorkflowSuggestionBaseline } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { httpStatusFromError, isDnsFailure, isTransportFailure } from '@n8n/backend-network';
import { InstanceAiConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import {
	isUniqueConstraintError,
	SharedWorkflowRepository,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import type { PubSubCommandMap } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { isQuotaExhaustedError, selfHealingOutputSchema } from '@n8n/instance-ai';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { errorChain } from '@n8n/utils/errors/error-chain';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { RetryError } from 'ai';
import { InstanceSettings } from 'n8n-core';
import { randomUUID } from 'node:crypto';

import { TelemetryProxy } from '@n8n/backend-services';

import { afterCommit, runInTransaction } from '../after-commit';
import { hasGraphChanges } from '../workflow-suggestions/workflow-suggestion-graph';
import { WorkflowSuggestionService } from '../workflow-suggestions/workflow-suggestion.service';
import type { SelfHealingInvestigation } from './database/self-healing-investigation.entity';
import type { SelfHealingConfiguration } from './database/self-healing-configuration.entity';
import type { SelfHealingResult } from './database/self-healing-result.entity';
import { SelfHealingConfigurationRepository } from './database/self-healing-configuration.repository';
import { SelfHealingInvestigationRepository } from './database/self-healing-investigation.repository';
import { SelfHealingResultRepository } from './database/self-healing-result.repository';
import type {
	SelfHealingRunInput,
	SelfHealingRunLifecycle,
	SelfHealingRunResult,
} from './self-healing-run';
import { SelfHealingRunner } from './self-healing-runner.service';
import { SelfHealingConfigurationService } from './self-healing-configuration.service';
import { SelfHealingExecutionReferenceService } from './self-healing-execution-reference.service';
import {
	SelfHealingResultService,
	type SelfHealingResultInput,
} from './self-healing-result.service';

export const SELF_HEALING_CANNOT_FIX_COOLDOWN_MS = Time.days.toMilliseconds;

type StartInvestigation = PubSubCommandMap['self-healing-failure'] & { projectId: string };

type ExistingWork =
	| { kind: 'investigation'; investigationId: string }
	| { kind: 'result'; resultId: string };

type SkipReason = NonNullable<
	InferTelemetryProps<
		typeof TELEMETRY_EVENT.SELF_HEALING.SELF_HEALING_EVALUATED_FAILURE
	>['skip_reason']
>;

function investigationErrorCode(failure: unknown) {
	const error = RetryError.isInstance(failure) ? failure.lastError : failure;
	// A credit failure can wrap a transport error or an HTTP 403.
	if (isQuotaExhaustedError(error)) return 'quota_exhausted';

	for (const cause of errorChain(error)) {
		const status =
			cause.httpStatusCode ?? cause.statusCode ?? cause.status ?? httpStatusFromError(cause);
		if (status === 401) return 'authentication_failed';
		if (status === 403) return 'permission_denied';
		if (status === 429) return 'rate_limited';
		if (status === 408 || status === 504) return 'timeout';
		if (cause.name === 'TimeoutError' || cause.name === 'ModelStreamStallError') return 'timeout';

		switch (cause.code) {
			case 'ETIMEDOUT':
			case 'UND_ERR_CONNECT_TIMEOUT':
			case 'UND_ERR_HEADERS_TIMEOUT':
			case 'UND_ERR_BODY_TIMEOUT':
				return 'timeout';
		}
		// Only pass the code. The transport helper also recognizes some messages.
		if (isDnsFailure({ code: cause.code })) return 'dns_failed';
		if (isTransportFailure({ code: cause.code })) return 'network_error';
	}
	return 'unknown';
}

/** A code that says why a run has no result. Never an error message. */
function noResultReason(run?: SelfHealingRunResult, error?: unknown) {
	if (!run) return 'not_started';
	if (run.status !== 'completed') return run.status;
	if (run.finishReason !== 'stop') return run.finishReason ?? 'unknown';
	if (!run.output) return 'invalid_output';
	// The run gave a valid answer, and `error` stopped the save.
	if (error instanceof BadRequestError) return 'invalid_candidate';
	if (error instanceof ConflictError) return 'workflow_changed';
	return 'save_failed';
}

@Service()
export class SelfHealingInvestigationService {
	constructor(
		private readonly investigations: SelfHealingInvestigationRepository,
		private readonly results: SelfHealingResultService,
		private readonly suggestions: WorkflowSuggestionService,
		private readonly resultRepository: SelfHealingResultRepository,
		private readonly ownership: SharedWorkflowRepository,
		private readonly executions: SelfHealingExecutionReferenceService,
		private readonly runner: SelfHealingRunner,
		private readonly txRunner: TransactionRunner,
		private readonly config: InstanceAiConfig,
		private readonly logger: Logger,
		private readonly configurations: SelfHealingConfigurationRepository,
		private readonly configurationService: SelfHealingConfigurationService,
		private readonly telemetry: TelemetryProxy,
		private readonly instanceSettings: InstanceSettings,
	) {}

	/** Admit an eligible failure. Automatic triggers belong to the caller. */
	async start(input: StartInvestigation): Promise<ExistingWork | null> {
		if (!this.config.workflowSuggestionsEnabled) {
			throw new BadRequestError('Self-healing investigations are disabled.');
		}
		// Self-healing is off. Investigations that are in progress continue.
		if (!(await this.configurationService.isEnabled())) return null;

		const configuration = await this.configurations.findForWorkflow(
			input.projectId,
			input.workflowId,
		);
		if (!configuration) {
			// Report the failure only when the project uses self-healing.
			if (
				this.instanceSettings.isLeader &&
				(await this.configurations.hasConfiguration(input.projectId))
			) {
				this.trackEvaluated(input, 'not_watched');
			}
			return null;
		}
		// Only failures in watched workflows get here, so the locked setup read is rare.
		if (!(await this.configurationService.canStartInvestigation())) return null;
		const skip = (reason: SkipReason) => {
			this.trackEvaluated(input, reason, configuration);
			return null;
		};

		const actor = await runInTransaction(this.txRunner, {}, async (ctx) => {
			const current = await this.configurations.findForUpdate(
				configuration.id,
				input.projectId,
				ctx,
			);
			if (!current) return null;

			return await this.configurationService.resolveActorOrPause(current, input.workflowId, ctx);
		});
		if (!actor) return skip('configuration_paused');

		await this.requireProject(input.workflowId, input.projectId);
		await this.suggestions.reconcileWorkflow(input.workflowId);

		const existing = await this.findExisting(input, configuration);
		if (existing) return existing;

		if (await this.resultRepository.isInCooldown(this.cooldownQuery(input))) {
			return skip('cooldown');
		}

		try {
			const baseline = await this.suggestions.captureBaseline(input.workflowId, actor.id);
			if (baseline.projectId !== input.projectId) {
				throw new NotFoundError('Workflow not found in this project.');
			}
			await this.executions.validateFailure(actor, baseline, input.executionId);

			const claimed = await this.claim(input, baseline, configuration.id);
			if (typeof claimed === 'string') return skip(claimed);
			if ('kind' in claimed) return claimed;
			this.trackEvaluated(input, null, configuration, claimed);

			// Wait for durable admission, not for the investigation to finish.
			try {
				await this.runner.start(claimed, actor);
			} catch (error) {
				this.logger.error('Could not queue a self-healing investigation.', {
					investigationId: claimed.id,
					error,
				});
				try {
					await this.failRun(claimed, error);
				} catch (cleanupError) {
					this.logger.error(
						'Could not release a self-healing claim after queue admission failed.',
						{ investigationId: claimed.id, error: cleanupError },
					);
				}
			}
			return { kind: 'investigation', investigationId: claimed.id };
		} catch (error) {
			// A unique constraint error means that another main started this investigation.
			if (!isUniqueConstraintError(error)) {
				skip(error instanceof ConflictError ? 'unpublished_changes' : 'other');
			}
			if (error instanceof ForbiddenError) {
				await this.configurationService.recheckAccess(
					configuration.id,
					input.projectId,
					input.workflowId,
				);
			}

			throw error;
		}
	}

	private trackEvaluated(
		input: StartInvestigation,
		skipReason: SkipReason | null,
		configuration?: SelfHealingConfiguration,
		investigation?: SelfHealingInvestigation,
	) {
		// Each main reaches the same skip decision, so only the leader reports it.
		if (skipReason && !this.instanceSettings.isLeader) return;

		const userId = configuration?.enabledById;
		this.telemetry.track(TELEMETRY_EVENT.SELF_HEALING.SELF_HEALING_EVALUATED_FAILURE, {
			execution_id: input.executionId,
			workflow_id: input.workflowId,
			project_id: input.projectId,
			workflow_version_id: input.workflowVersionId ?? null,
			failed_at: input.failedAt ?? null,
			error_type: input.errorType ?? null,
			error_node_type: input.errorNodeType ?? null,
			configuration_id: configuration?.id ?? null,
			decision: skipReason ? 'skip' : 'investigate',
			skip_reason: skipReason,
			investigation_id: investigation?.id ?? null,
			...(userId ? { user_id: userId } : {}),
		});
	}

	private trackFinished(
		investigation: SelfHealingInvestigation,
		reason: string,
		run: SelfHealingRunResult | undefined,
		{
			result,
			error,
		}: {
			result?: { id: string; outcome: SelfHealingResult['outcome'] } | null;
			error?: unknown;
		},
	) {
		this.telemetry.track(TELEMETRY_EVENT.SELF_HEALING.SELF_HEALING_FINISHED_INVESTIGATION, {
			investigation_id: investigation.id,
			execution_id: investigation.executionId,
			workflow_id: investigation.workflowId,
			project_id: investigation.projectId,
			thread_id: investigation.threadId,
			run_id: investigation.runId,
			user_id: investigation.backgroundUserId,
			baseline_version_id: investigation.publishedVersionId,
			outcome: result?.outcome ?? 'no_result',
			termination_reason: reason,
			...((reason === 'errored' || reason === 'not_started' || reason === 'save_failed') && {
				error_code: investigationErrorCode(reason === 'errored' ? run?.error : error),
			}),
			result_id: result?.id ?? null,
			duration_seconds: run?.usage.durationSeconds ?? null,
			turns: run?.usage.turns ?? null,
			token_usage_by_model:
				run?.tokenUsage?.map((usage) => ({
					model: usage.model,
					uncached_input: usage.uncachedInput,
					cache_read: usage.cacheRead,
					cache_write: usage.cacheWrite,
					output: usage.output,
				})) ?? null,
			credits_charged: run && 'credits' in run.usage ? run.usage.credits : null,
		});
	}

	private async findExisting(
		input: StartInvestigation,
		configuration: SelfHealingConfiguration,
		ctx: OperationContext = {},
	): Promise<ExistingWork | null> {
		const executionInvestigation = await this.investigations.getForExecution(
			input.workflowId,
			input.executionId,
			ctx,
		);
		if (executionInvestigation) {
			// Another delivery of this failure started the investigation and sent the event.
			return { kind: 'investigation', investigationId: executionInvestigation.id };
		}

		const unfinishedInvestigation = await this.investigations.getUnfinishedForWorkflow(
			input.workflowId,
			ctx,
		);
		if (unfinishedInvestigation) {
			afterCommit(ctx, () => this.trackEvaluated(input, 'investigation_running', configuration));
			return { kind: 'investigation', investigationId: unfinishedInvestigation.id };
		}

		const result = await this.resultRepository.getOpenForWorkflow(
			input.workflowId,
			input.projectId,
			ctx,
		);
		if (!result) return null;
		afterCommit(ctx, () => this.trackEvaluated(input, 'result_awaiting_review', configuration));
		return { kind: 'result', resultId: result.id };
	}

	private async claim(
		input: StartInvestigation,
		baseline: WorkflowSuggestionBaseline,
		configurationId: number,
	) {
		type Claim = SkipReason | ExistingWork | SelfHealingInvestigation;
		return await runInTransaction(this.txRunner, {}, async (ctx): Promise<Claim> => {
			const configuration = await this.configurations.findForUpdate(
				configurationId,
				input.projectId,
				ctx,
			);
			if (!configuration) return 'other';

			const actor = await this.configurationService.resolveActorOrPause(
				configuration,
				input.workflowId,
				ctx,
			);
			if (!actor) return 'configuration_paused';
			if (actor.id !== baseline.backgroundUserId) return 'other';

			await this.suggestions.readWorkflowTargetForApply(input.workflowId, ctx);
			const existing = await this.findExisting(input, configuration, ctx);
			if (existing) return existing;

			await this.suggestions.requireCurrentBaseline(baseline, ctx);
			if (await this.resultRepository.isInCooldown(this.cooldownQuery(input), ctx)) {
				return 'cooldown';
			}

			return await this.investigations.createInvestigation(
				{
					baseline,
					configurationId,
					executionId: input.executionId,
					threadId: randomUUID(),
					runId: randomUUID(),
				},
				ctx,
			);
		});
	}

	private cooldownQuery({ workflowId, projectId }: StartInvestigation) {
		const completedAfter = new Date(Date.now() - SELF_HEALING_CANNOT_FIX_COOLDOWN_MS);
		return { workflowId, projectId, completedAfter };
	}

	private async failRun(
		investigation: SelfHealingInvestigation,
		error: unknown,
		completedRun?: SelfHealingRunResult,
	) {
		if (error instanceof ForbiddenError) {
			await this.configurationService.recheckAccess(
				investigation.configurationId,
				investigation.projectId,
				investigation.workflowId,
			);
		}

		await this.finishWithoutResult(
			investigation,
			noResultReason(completedRun, error),
			completedRun,
			error,
		);
	}

	/** Only the investigation ID crosses the queue. Recheck its scope before opening a workspace. */
	async loadClaim(scope: {
		investigationId: string;
		userId: string;
		projectId: string;
		threadId: string;
	}): Promise<{ input: SelfHealingRunInput; lifecycle: SelfHealingRunLifecycle }> {
		const investigation = await this.investigations.findInvestigation(scope.investigationId);
		if (
			!investigation ||
			investigation.finishedAt ||
			investigation.threadId !== scope.threadId ||
			investigation.backgroundUserId !== scope.userId ||
			investigation.projectId !== scope.projectId
		) {
			throw new ForbiddenError('No matching self-healing investigation.');
		}
		const { projectId, workflowId, configurationId, executionId, threadId, runId } = investigation;
		try {
			const authorized = await runInTransaction(this.txRunner, {}, async (ctx) => {
				const current = await this.configurations.findForUpdate(configurationId, projectId, ctx);
				if (!current?.enabled || current.enabledById !== scope.userId) return null;
				const covering = await this.configurations.findForWorkflow(projectId, workflowId, ctx);
				if (covering?.id !== configurationId) return null;
				const user = await this.configurationService.resolveActorOrPause(current, workflowId, ctx);
				return user ? { user, includeSubWorkflows: current.includeSubWorkflows } : null;
			});
			if (!authorized || authorized.user.id !== scope.userId)
				throw new ForbiddenError('The self-healing configuration or actor changed.');
			const { user, includeSubWorkflows } = authorized;
			const baseline = await this.suggestions.captureBaseline(workflowId, user.id);
			if (
				baseline.projectId !== projectId ||
				baseline.expectedBaseline.publishedVersionId !== investigation.publishedVersionId
			)
				throw new ConflictError('The published workflow changed.');
			await this.executions.validateFailure(user, baseline, executionId);
			return {
				input: {
					user,
					baseline,
					configurationId,
					executionId,
					includeSubWorkflows,
				},
				lifecycle: {
					threadId,
					runId,
					onComplete: async (run, signal) => {
						try {
							await this.handleRunCompletion(investigation, baseline, run, signal);
						} catch (error) {
							await this.failRun(investigation, error, run);
							throw error;
						}
					},
				},
			};
		} catch (error) {
			await this.failRun(investigation, error);
			throw error;
		}
	}

	private async handleRunCompletion(
		investigation: SelfHealingInvestigation,
		baseline: WorkflowSuggestionBaseline,
		run: SelfHealingRunResult,
		signal: AbortSignal,
	) {
		if (run.status !== 'completed' || run.finishReason !== 'stop' || !run.output) {
			if (run.error instanceof ForbiddenError) throw run.error;
			await this.finishWithoutResult(investigation, noResultReason(run), run);
			return;
		}

		const output = run.output;
		const result: SelfHealingResultInput = {
			output,
			usage: run.usage,
			completedAt: new Date().toISOString(),
		};

		if (output.candidateWorkflowIds.length > 0) {
			if (!run.candidates) throw new BadRequestError('The candidate files are unavailable.');

			const missingSetup: string[] = [];
			result.candidates = [];
			for (const { baseline, compile } of run.candidates) {
				const candidate = await compile();
				if (!candidate.success) throw new BadRequestError(candidate.errors.join('\n'));
				const { nodes, connections } = candidate.workflow;
				if (!hasGraphChanges(baseline.original, { nodes, connections })) continue;

				const workflowName = baseline.original.name;
				missingSetup.push(
					...Object.entries(candidate.credentialResolution.mockedCredentialsByNode).map(
						([node, types]) =>
							`- Connect credentials for ${node} in "${workflowName}": ${types.join(', ')}`,
					),
					...candidate.warnings
						.filter(({ code }) => code === 'unresolved_placeholders')
						.map(({ message }) => `- In "${workflowName}": ${message}`),
				);
				result.candidates.push({ baseline, graph: { nodes, connections } });
			}

			if (output.outcome === 'fix_ready' && missingSetup.length > 0) {
				result.output = {
					...output,
					outcome: 'needs_you',
					summary: 'Complete the missing setup to use this repair',
					report:
						'**What happened**\n\n' +
						`The proposed repair still needs setup:\n\n${missingSetup.join('\n')}\n\n` +
						'**What changed**\n\n' +
						'The proposed repair has not been applied. ' +
						'Simulated verification does not confirm that this setup works. ' +
						'Continue in chat to complete the setup and verify the repair.',
				};
			}
		}

		if (output.outcome === 'fix_ready' && !result.candidates?.length) {
			throw new BadRequestError('The suggestion has no workflow changes.');
		}

		const outputFields = selfHealingOutputSchema.shape;
		result.output = {
			...result.output,
			summary: outputFields.summary.parse(scrubSecretsInText(result.output.summary)),
			report: scrubSecretsInText(result.output.report).slice(
				0,
				outputFields.report.maxLength ?? undefined,
			),
		};

		await this.suggestions.requireCurrentBaseline(baseline);
		signal.throwIfAborted();
		const saved = await this.results.complete({
			investigationId: investigation.id,
			baseline,
			...result,
			signal,
		});
		// No saved result means that the configuration was paused or deleted during the run.
		this.trackFinished(investigation, saved ? 'completed' : 'not_saved', run, { result: saved });
	}

	async cancel(investigation: SelfHealingInvestigation) {
		// Only a discarded message is certain to have no execution that can settle the claim.
		if ((await this.runner.cancel(investigation.threadId)) === 'discarded') {
			await this.finishWithoutResult(investigation, 'cancelled');
		}
	}

	async reconcile(signal?: AbortSignal) {
		for (const investigation of await this.investigations.listUnfinished()) {
			if (signal?.aborted) return;
			try {
				// A live process can send heartbeats even when a tool stops responding.
				if (Date.now() - investigation.createdAt.getTime() >= Time.days.toMilliseconds) {
					if (await this.finishWithoutResult(investigation, 'timeout')) {
						await this.runner.cancel(investigation.threadId);
					}
				} else if (await this.runner.isInterrupted(investigation)) {
					await this.finishWithoutResult(investigation, 'crash_interrupted');
				}
			} catch (error) {
				this.logger.warn('Could not reconcile a self-healing investigation.', {
					investigationId: investigation.id,
					error,
				});
			}
		}
	}

	/** Close an investigation that has no result, and report it. */
	private async finishWithoutResult(
		investigation: SelfHealingInvestigation,
		reason: string,
		run?: SelfHealingRunResult,
		error?: unknown,
	) {
		const finished = await this.investigations.finishWithoutResult(investigation.id);
		// Another main can finish the investigation first. Then it sent the event.
		// A deleted investigation has no other reporter.
		if (finished || !(await this.investigations.findInvestigation(investigation.id))) {
			this.trackFinished(investigation, reason, run, { error });
		}
		return finished;
	}

	private async requireProject(workflowId: string, projectId: string) {
		const owner = await this.ownership.getWorkflowOwningProject(workflowId);
		if (owner?.id !== projectId) throw new NotFoundError('Workflow not found in this project.');
	}
}
