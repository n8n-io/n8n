import {
	type ExecutionSelfHealingStatusBatchResponse,
	type InboxSelfHealingItem,
	type SelfHealingResultUsage,
	type WorkflowSelfHealingStatus,
	type WorkflowSelfHealingStatusBatchResponse,
	type WorkflowSuggestionGraph,
	selfHealingResultContentSchema,
	type SelfHealingExecutionReference,
	type SelfHealingOriginalAction,
	type SelfHealingResultDetail,
	type SelfHealingResultActionResponse,
	type SelfHealingResultWorkflow,
	type SelfHealingResultWorkflowCall,
	type WorkflowSuggestionAppliedVersion,
	type WorkflowSuggestionBaseline,
	type WorkflowSuggestionProposalDetail,
} from '@n8n/api-types';
import { RoleService, TelemetryProxy } from '@n8n/backend-services';
import {
	SharedWorkflowRepository,
	TransactionRunner,
	UserRepository,
	WorkflowDependencyRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { SelfHealingOutput } from '@n8n/instance-ai';
import { ConflictError, ForbiddenError, NotFoundError, UnexpectedError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import sortBy from 'lodash/sortBy';
import uniqBy from 'lodash/uniqBy';

import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { InboxSourceQuery } from '../../inbox/inbox-source.registry';
import { afterCommit, runInTransaction } from '../after-commit';
import { WorkflowSuggestionActionsService } from '../workflow-suggestions/workflow-suggestion-actions.service';
import { hasGraphChanges } from '../workflow-suggestions/workflow-suggestion-graph';
import {
	WorkflowSuggestionService,
	type PreparedWorkflowSuggestion,
} from '../workflow-suggestions/workflow-suggestion.service';
import type { SelfHealingResult } from './database/self-healing-result.entity';
import type { SelfHealingInvestigation } from './database/self-healing-investigation.entity';
import { SelfHealingConfigurationRepository } from './database/self-healing-configuration.repository';
import { SelfHealingInvestigationRepository } from './database/self-healing-investigation.repository';
import {
	SelfHealingResultRepository,
	type SelfHealingInboxAccess,
} from './database/self-healing-result.repository';
import {
	REVIEWER_SCOPES,
	SelfHealingConfigurationService,
} from './self-healing-configuration.service';
import { SelfHealingExecutionReferenceService } from './self-healing-execution-reference.service';
import { pruneWorkflowHierarchy } from './self-healing-hierarchy';

const MAX_HIERARCHY_DEPTH = 10;
const MAX_HIERARCHY_WORKFLOWS = 100;

type ResultHierarchy = Pick<SelfHealingResultDetail, 'workflows' | 'calls'>;

export type SelfHealingResultInput = {
	output: SelfHealingOutput;
	usage: SelfHealingResultUsage;
	candidates?: Array<{
		baseline: WorkflowSuggestionBaseline;
		graph: WorkflowSuggestionGraph;
	}>;
	completedAt: string;
};

@Service()
export class SelfHealingResultService {
	constructor(
		private readonly results: SelfHealingResultRepository,
		private readonly suggestions: WorkflowSuggestionService,
		private readonly actions: WorkflowSuggestionActionsService,
		private readonly ownership: SharedWorkflowRepository,
		private readonly executionReferences: SelfHealingExecutionReferenceService,
		private readonly txRunner: TransactionRunner,
		private readonly investigations: SelfHealingInvestigationRepository,
		private readonly users: UserRepository,
		private readonly roles: RoleService,
		private readonly configurations: SelfHealingConfigurationRepository,
		private readonly configurationService: SelfHealingConfigurationService,
		private readonly dependencies: WorkflowDependencyRepository,
		private readonly workflowFinder: WorkflowFinderService,
		private readonly telemetry: TelemetryProxy,
	) {}

	private trackState(
		result: SelfHealingResult,
		newState: SelfHealingResultDetail['reviewState'],
		changedWorkflowCount: number,
		change: {
			userId?: string;
			originalAction?: SelfHealingOriginalAction;
			published?: boolean;
		} = {},
	) {
		this.telemetry.track(TELEMETRY_EVENT.SELF_HEALING.SELF_HEALING_CHANGED_RESULT_STATE, {
			result_id: result.id,
			workflow_id: result.workflowId,
			project_id: result.projectId,
			result_kind: result.outcome,
			new_state: newState,
			// A system change is attributed to the user who enabled the configuration.
			user_id: change.userId ?? result.backgroundUserId,
			original_action: change.originalAction ?? null,
			changed_workflow_count: changedWorkflowCount,
			published: change.published ?? null,
		});
	}

	/** Report a result that closed because one of its workflows changed. */
	async trackOutdated(resultId: string) {
		const result = await this.results.findById(resultId);
		if (!result) return;
		const suggestions = await this.suggestions.getForResult(resultId);
		this.trackState(result, 'outdated', suggestions.length);
	}

	private async getInboxAccess(userId: string) {
		const user = await this.users.findByIdWithRole(userId);
		if (!user || user.disabled) {
			throw new ForbiddenError('Workflow edit access is required.');
		}
		return await this.getReviewerAccess(user);
	}

	async listForInbox(user: User, query: InboxSourceQuery): Promise<InboxSelfHealingItem[]> {
		const access = await this.getInboxAccess(user.id);
		const rows = await this.results.listForInbox(access, query);

		return rows.map((row) => ({
			...row,
			type: 'self_healing_result',
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
			completedAt: row.completedAt.toISOString(),
		}));
	}

	async countForInbox(user: User) {
		const access = await this.getInboxAccess(user.id);
		return await this.results.countForInbox(access);
	}

	private async getReviewerAccess(user: User): Promise<SelfHealingInboxAccess> {
		const [projectRoles, workflowRoles] = await Promise.all([
			this.roles.rolesWithScope('project', REVIEWER_SCOPES),
			this.roles.rolesWithScope('workflow', REVIEWER_SCOPES),
		]);
		return { user, globalScopes: REVIEWER_SCOPES, projectRoles, workflowRoles };
	}

	async getWorkflowStatuses(
		user: User,
		workflowIds: string[],
	): Promise<WorkflowSelfHealingStatusBatchResponse> {
		if (user.disabled || !(await this.configurationService.isEnabled())) return {};

		const readableIds = [
			...(await this.workflowFinder.findWorkflowIdsWithScopeForUser(
				[...new Set(workflowIds)],
				user,
				['workflow:read'],
			)),
		];
		if (readableIds.length === 0) return {};

		const access = await this.getReviewerAccess(user);
		const [covering, openSummaries] = await Promise.all([
			this.configurations.findCoveringByWorkflowIds(readableIds),
			this.results.findOpenSummaryByWorkflowIds(access, readableIds),
		]);
		const coveringByWorkflowId = new Map(covering.map((row) => [row.workflowId, row]));
		const configurableProjects = await this.configurationService.canConfigureProjects(
			user,
			covering.map((row) => row.projectId),
		);

		const entries: Array<[string, WorkflowSelfHealingStatus]> = [];
		for (const workflowId of readableIds) {
			const match = coveringByWorkflowId.get(workflowId);
			const covered = match?.enabled ?? false;
			const configurationId =
				match && configurableProjects.has(match.projectId) ? match.configurationId : null;
			const openSummary = openSummaries.get(workflowId);
			const openFixCount = openSummary?.openFixCount ?? 0;
			const latestOpenFix = openSummary?.latestOpenFix ?? null;

			if (covered || configurationId !== null || openFixCount > 0) {
				entries.push([workflowId, { covered, configurationId, openFixCount, latestOpenFix }]);
			}
		}
		// Imported workflow IDs are free-form, so plain key assignment could hit `__proto__`.
		return Object.fromEntries(entries);
	}

	async getExecutionStatuses(
		user: User,
		executionIds: string[],
	): Promise<ExecutionSelfHealingStatusBatchResponse> {
		if (user.disabled || !(await this.configurationService.isEnabled())) return {};

		const access = await this.getReviewerAccess(user);
		const byExecutionId = await this.results.findOpenByExecutionIds(access, [
			...new Set(executionIds),
		]);
		if (byExecutionId.size === 0) return {};

		// The result detail shows the execution only with `execution:read`, so the link does too.
		const workflowIds = [...new Set([...byExecutionId.values()].map((s) => s.workflowId))];
		const executionReadable = await this.workflowFinder.findWorkflowIdsWithScopeForUser(
			workflowIds,
			user,
			['workflow:read', 'execution:read'],
		);
		return Object.fromEntries(
			[...byExecutionId].filter(([, status]) => executionReadable.has(status.workflowId)),
		);
	}

	/** Saved results stay open for review even when self-healing is off or its check fails. */
	async isInboxAvailable(): Promise<boolean> {
		if (await this.results.hasAnyResults()) return true;
		return await this.configurationService.isEnabled();
	}

	async complete({
		investigationId,
		baseline,
		signal,
		...input
	}: SelfHealingResultInput & {
		investigationId: string;
		baseline: WorkflowSuggestionBaseline;
		signal?: AbortSignal;
	}) {
		signal?.throwIfAborted();
		const investigation = await this.investigations.findInvestigation(investigationId, {});
		if (!investigation) return null;
		if (investigation.resultId) {
			return await this.results.getResult(investigation.resultId, investigation);
		}
		if (
			baseline.workflowId !== investigation.workflowId ||
			baseline.projectId !== investigation.projectId ||
			baseline.backgroundUserId !== investigation.backgroundUserId ||
			baseline.expectedBaseline.publishedVersionId !== investigation.publishedVersionId
		) {
			throw new UnexpectedError('The baseline does not belong to the investigation.');
		}

		const { content, completedAt, suggestions } = await this.prepareResult(investigation, input);
		signal?.throwIfAborted();

		return await runInTransaction(this.txRunner, {}, async (ctx) => {
			const configuration = await this.configurations.findForUpdate(
				investigation.configurationId,
				investigation.projectId,
				ctx,
			);
			if (!configuration) return null;

			const current = await this.investigations.findInvestigation(investigationId, ctx);
			if (!current) return null;
			if (current.resultId) {
				return await this.results.getResult(current.resultId, current, ctx);
			}
			if (current.finishedAt) {
				throw new ConflictError('The self-healing investigation has already finished.');
			}

			const actor = await this.configurationService.resolveActorOrPause(
				configuration,
				current.workflowId,
				ctx,
			);
			if (!actor) {
				await this.investigations.finishWithoutResult(investigationId, ctx);
				return null;
			}

			const targets = [baseline, ...suggestions.map((suggestion) => suggestion.baseline)];
			for (const target of sortBy(uniqBy(targets, 'workflowId'), 'workflowId')) {
				await this.suggestions.readWorkflowTargetForApply(target.workflowId, ctx);
				await this.suggestions.requireCurrentBaseline(target, ctx);
			}
			signal?.throwIfAborted();

			const result = await this.results.createResult(
				{
					configurationId: current.configurationId,
					workflowId: current.workflowId,
					projectId: current.projectId,
					backgroundUserId: current.backgroundUserId,
					executionId: current.executionId,
					...content,
					completedAt,
				},
				ctx,
			);
			for (const prepared of suggestions) {
				await this.suggestions.createSuggestion(prepared, result.id, ctx);
			}

			await this.investigations.completeWithResult(investigationId, result.id, ctx);
			// Abort before commit so the result and its suggestions roll back together.
			signal?.throwIfAborted();
			afterCommit(ctx, () => this.trackState(result, result.reviewState, suggestions.length));
			return result;
		});
	}

	private async prepareResult(
		investigation: SelfHealingInvestigation,
		input: SelfHealingResultInput,
	) {
		if (investigation.finishedAt) {
			throw new ConflictError('The self-healing investigation has already finished.');
		}

		const { output, candidates = [] } = input;

		const content = selfHealingResultContentSchema.parse({
			outcome: output.outcome,
			summary: output.summary,
			report: output.report,
			usage: input.usage,
		});

		const changed = candidates.filter(({ baseline: { original }, graph }) =>
			hasGraphChanges(original, graph),
		);
		if (output.outcome === 'fix_ready' && changed.length === 0) {
			throw new ConflictError('The suggestion has no workflow changes.');
		}

		const suggestions: PreparedWorkflowSuggestion[] = [];
		for (const candidate of changed) {
			suggestions.push(
				await this.suggestions.prepareSuggestion(candidate.baseline, {
					graph: candidate.graph,
					explanation: output.summary,
					resultKind: output.outcome === 'fix_ready' ? 'fix_ready' : 'needs_you',
				}),
			);
		}

		const actor = await this.suggestions.requireEditor(
			investigation.backgroundUserId,
			investigation.workflowId,
		);
		await this.executionReferences.validateReference(
			actor,
			investigation.workflowId,
			investigation.executionId,
		);

		return { content, completedAt: new Date(input.completedAt), suggestions };
	}

	async getDetail(
		user: User,
		projectId: string,
		workflowId: string,
		resultId: string,
	): Promise<SelfHealingResultDetail> {
		const authorized = await this.getResultForEditor(user, projectId, workflowId, resultId);
		const { reviewer, suggestions } = authorized;
		let result = authorized.result;
		await this.requireCurrentProject(workflowId, projectId);

		let proposals = await this.suggestions.getProposals(reviewer, projectId, suggestions);
		if (proposals.length > 0) {
			// A concurrent closure commits the result and its suggestions together.
			result = await this.results.getResult(resultId, { projectId, workflowId });
			if (result.reviewState !== 'open' && proposals.some(({ state }) => state === 'pending')) {
				const current = await this.getSuggestions(result);
				proposals = await this.suggestions.getProposals(reviewer, projectId, current);
			}
		}

		const execution = await this.executionReferences.getReference(
			reviewer,
			workflowId,
			result.executionId,
		);
		const hierarchy = await this.getWorkflowHierarchy(reviewer, result, proposals);
		return this.toDetail(result, proposals, hierarchy, execution);
	}

	private async getWorkflowHierarchy(
		reviewer: User,
		result: SelfHealingResult,
		proposals: WorkflowSuggestionProposalDetail[],
	): Promise<ResultHierarchy> {
		const suggestionIds = new Map(
			proposals.map(({ workflowId, suggestionId }) => [workflowId, suggestionId]),
		);
		const calls = await this.findCurrentCalls(result);
		const hierarchy = pruneWorkflowHierarchy(
			result.workflowId,
			calls,
			new Set(suggestionIds.keys()),
		);
		const readable = await this.workflowFinder.findWorkflowsByIdsForUser(
			hierarchy.workflowIds,
			reviewer,
			['workflow:read'],
		);
		const names = new Map(readable.map(({ id, name }) => [id, name]));

		return {
			workflows: hierarchy.workflowIds.flatMap((workflowId): SelfHealingResultWorkflow[] => {
				const name = names.get(workflowId);
				if (name === undefined) return [];
				const suggestionId = suggestionIds.get(workflowId) ?? null;
				return [
					{ workflowId, name, change: suggestionId ? 'modified' : 'unchanged', suggestionId },
				];
			}),
			calls: hierarchy.calls.filter(
				({ callerWorkflowId, calledWorkflowId }) =>
					names.has(callerWorkflowId) && names.has(calledWorkflowId),
			),
		};
	}

	private async findCurrentCalls({ workflowId, projectId }: SelfHealingResult) {
		const calls: SelfHealingResultWorkflowCall[] = [];
		const visited = new Set([workflowId]);
		let frontier = [workflowId];
		for (let depth = 0; depth < MAX_HIERARCHY_DEPTH && frontier.length > 0; depth++) {
			const found = await this.dependencies.findWorkflowCalls(frontier, {});
			const owners = await this.ownership.findOwnerProjectsByWorkflowIds(
				found.map(({ calledWorkflowId }) => calledWorkflowId),
			);

			frontier = [];
			for (const call of found) {
				const called = call.calledWorkflowId;
				if (!visited.has(called)) {
					if (owners.get(called)?.id !== projectId) continue;
					if (visited.size >= MAX_HIERARCHY_WORKFLOWS) continue;
					visited.add(called);
					frontier.push(called);
				}
				calls.push(call);
			}
		}
		return calls;
	}

	private toDetail(
		result: SelfHealingResult,
		suggestions: WorkflowSuggestionProposalDetail[],
		hierarchy: ResultHierarchy,
		execution: SelfHealingExecutionReference,
	): SelfHealingResultDetail {
		return {
			resultId: result.id,
			workflowId: result.workflowId,
			projectId: result.projectId,
			backgroundUserId: result.backgroundUserId,
			outcome: result.outcome,
			summary: result.summary,
			report: result.report,
			usage: result.usage,
			createdAt: result.createdAt.toISOString(),
			updatedAt: result.updatedAt.toISOString(),
			completedAt: result.completedAt.toISOString(),
			reviewState: result.reviewState,
			suggestions,
			...hierarchy,
			execution,
		};
	}

	async act(
		user: User,
		projectId: string,
		workflowId: string,
		resultId: string,
		action: WorkflowSuggestionAppliedVersion['action'],
		clientId?: string,
		originalAction?: SelfHealingOriginalAction,
	): Promise<SelfHealingResultActionResponse> {
		const { result, reviewer, suggestions } = await this.getResultForEditor(
			user,
			projectId,
			workflowId,
			resultId,
		);
		await this.requireCurrentProject(workflowId, projectId);
		const allowedOutcomes = action === 'apply' ? ['fix_ready', 'needs_you'] : ['fix_ready'];
		if (suggestions.length === 0 || !allowedOutcomes.includes(result.outcome)) {
			throw new ConflictError("This fix isn't ready to apply. Review the report for next steps.");
		}
		const publication = await this.actions.apply(
			reviewer,
			projectId,
			suggestions,
			action,
			clientId,
		);

		const execution = await this.executionReferences.getReference(
			reviewer,
			workflowId,
			result.executionId,
		);
		const current = await this.results.getResult(resultId, { projectId, workflowId });
		// An outdated close is reported where it occurs.
		if (result.reviewState === 'open' && current.reviewState === 'applied') {
			this.trackState(current, 'applied', suggestions.length, {
				userId: reviewer.id,
				originalAction,
				published: action === 'approve-and-publish' && publication.publishError === undefined,
			});
		}
		const proposals = await this.suggestions.getProposals(
			reviewer,
			projectId,
			await this.getSuggestions(current),
		);
		const hierarchy = await this.getWorkflowHierarchy(reviewer, current, proposals);
		return {
			...this.toDetail(current, proposals, hierarchy, execution),
			...publication,
		};
	}

	async dismiss(
		user: User,
		projectId: string,
		workflowId: string,
		resultId: string,
		originalAction?: SelfHealingOriginalAction,
	) {
		const outcome = await runInTransaction(this.txRunner, {}, async (ctx) => {
			const { result, reviewer, suggestions } = await this.getResultForEditor(
				user,
				projectId,
				workflowId,
				resultId,
				ctx,
			);
			if (result.reviewState === 'dismissed') return 'already_closed';

			if (!suggestions.some((suggestion) => suggestion.workflowId === workflowId)) {
				await this.requireCurrentProject(workflowId, projectId, ctx);
			}
			const trackDismissed = () =>
				afterCommit(ctx, () =>
					this.trackState(result, 'dismissed', suggestions.length, {
						userId: user.id,
						originalAction,
					}),
				);
			if (suggestions.length > 0) {
				const discard = await this.actions.discardPending(reviewer, projectId, suggestions, ctx);
				if (discard === 'discarded') trackDismissed();
				return discard;
			}
			// A Could not fix result is created closed. A dismiss request changes nothing.
			if (result.reviewState === 'closed') return 'dismissed';
			if (!(await this.results.closeResult(result.id, 'dismissed', ctx))) return 'already_closed';
			trackDismissed();
			return 'dismissed';
		});

		// Commit outdated reconciliation before rejecting a stale project route.
		if (outcome === 'unavailable') {
			throw new NotFoundError(
				'This result is no longer available in this project. Refresh the page.',
			);
		}
		if (outcome === 'already_closed') {
			throw new ConflictError('This result is already closed.');
		}
		return await this.getDetail(user, projectId, workflowId, resultId);
	}

	private async getResultForEditor(
		user: User,
		projectId: string,
		workflowId: string,
		resultId: string,
		ctx: OperationContext = {},
	) {
		const reviewer = await this.suggestions.requireEditor(user.id, workflowId, ctx);
		const result = await this.results.getResult(resultId, { projectId, workflowId }, ctx);
		const isReviewer = await this.configurations.isReviewer(result.configurationId, user.id, ctx);
		if (!isReviewer) {
			throw new NotFoundError('Self-healing result not found.');
		}
		return { result, reviewer, suggestions: await this.getSuggestions(result, ctx) };
	}

	private async getSuggestions(result: SelfHealingResult, ctx: OperationContext = {}) {
		const suggestions = await this.suggestions.getForResult(result.id, ctx);
		return suggestions.sort(
			(a, b) =>
				Number(b.workflowId === result.workflowId) - Number(a.workflowId === result.workflowId),
		);
	}

	private async requireCurrentProject(
		workflowId: string,
		projectId: string,
		ctx: OperationContext = {},
	) {
		const owner = await this.ownership.getWorkflowOwningProject(workflowId, ctx);
		if (owner?.id !== projectId) {
			throw new NotFoundError(
				'This result is no longer available in this project. Refresh the page.',
			);
		}
	}
}
