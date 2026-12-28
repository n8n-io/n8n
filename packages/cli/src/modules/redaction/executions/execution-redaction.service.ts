import { LicenseState, Logger } from '@n8n/backend-common';
import {
	EventService,
	type ExecutionRedaction,
	type ExecutionRedactionOptions,
	type RedactableExecution,
	loginOf,
} from '@n8n/backend-services';
import { isEntityNotFoundError, type Project, WorkflowRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import {
	channelsToPolicy,
	EXECUTE_WORKFLOW_NODE_TYPE,
	type INode,
	type IRunData,
	mergeRedactionChannels,
	policyToChannels,
	runDataUsedCredentialIds,
	runDataUsedDynamicCredentials,
	WorkflowExecuteMode,
	WorkflowSettings,
	RETRIEVER_WORKFLOW_LANGCHAIN_NODE_TYPE,
	WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
} from 'n8n-workflow';

import { ForbiddenError, ScopeForbiddenError } from '@n8n/errors';
import { hasGlobalScope, type Scope } from '@n8n/permissions';

import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks/credentials-permission-checker';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { InstanceRedactionEnforcementService } from '../instance-redaction-enforcement.service';

import type {
	IExecutionRedactionStrategy,
	RedactionContext,
} from './execution-redaction.interfaces';
import { FullItemRedactionStrategy } from './strategies/full-item-redaction.strategy';

const MANUAL_MODES: ReadonlySet<WorkflowExecuteMode> = new Set(['manual']);

/**
 * Who can reveal any execution that used a deleted credential. Nobody can use a
 * deleted credential, and n8n does not know who could use it before. A holder of
 * this scope could share any credential with themselves while it existed, so
 * this gives them no new access. Owners and admins have it by default.
 */
const DELETED_CREDENTIAL_REVEAL_SCOPE: Scope = 'credential:share';

/**
 * Orchestrates the execution redaction pipeline with batch permission resolution.
 *
 * Responsibilities:
 *   1. Resolve `userCanReveal` with a single DB call for any number of executions.
 *   2. Build a `RedactionContext` per execution.
 *   3. Construct the strategy pipeline based on policy and request options.
 *   4. Run each strategy in order; strategies own all data mutations.
 *
 * Policy evaluation and permission checks live here.
 * Data transformation lives in the strategies.
 */
const SUB_WORKFLOW_CALLER_NODE_TYPES = new Set([
	EXECUTE_WORKFLOW_NODE_TYPE,
	WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
	RETRIEVER_WORKFLOW_LANGCHAIN_NODE_TYPE,
]);

@Service()
export class ExecutionRedactionService implements ExecutionRedaction {
	constructor(
		private readonly logger: Logger,
		private readonly licenseState: LicenseState,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly eventService: EventService,
		private readonly fullItemRedactionStrategy: FullItemRedactionStrategy,
		private readonly credentialsPermissionChecker: CredentialsPermissionChecker,
		private readonly workflowRepository: WorkflowRepository,
		private readonly instanceRedactionEnforcementService: InstanceRedactionEnforcementService,
		private readonly ownershipService: OwnershipService,
	) {}

	/** Policies resolved by {@link resolveOversizedBasePolicies}, for the executions of one call. */
	private readonly oversizedBasePolicies = new WeakMap<
		RedactableExecution,
		WorkflowSettings.RedactionPolicy
	>();

	async init(): Promise<void> {
		this.logger.debug('Initializing ExecutionRedactionService...');
	}

	/**
	 * Thin wrapper around `processExecutions` for single-execution callers.
	 *
	 * With `keepOriginal: true`, the original execution is never mutated. Returns
	 * either the original (if no redaction needed) or a structuredClone with
	 * redaction applied. Callers can check referential equality to determine
	 * whether redaction occurred.
	 */
	async processExecution(
		execution: RedactableExecution,
		options: ExecutionRedactionOptions,
	): Promise<RedactableExecution> {
		const executions = [execution];
		await this.processExecutions(executions, options);
		return executions[0];
	}

	/**
	 * Processes a list of executions and applies redaction based on the provided options.
	 * A single DB query resolves reveal permissions for any number of executions on both
	 * the redact and reveal paths.
	 *
	 * @param executions - The executions to process (mutated in place)
	 * @param options - Options for redaction processing
	 */
	async processExecutions(
		executions: RedactableExecution[],
		options: ExecutionRedactionOptions,
	): Promise<void> {
		if (executions.length === 0) return;

		// A queued/just-inserted execution row carries no run data yet
		// (`executionData.data` is empty until the runner writes its first
		// snapshot). The repository's unflatten step returns `data: undefined`
		// for those rows. There is nothing to redact and no policy to apply,
		// so short-circuit before any strategy reads `execution.data.*` and
		// crashes on the undefined. Surfaces under parallel evaluations,
		// which leave several rows in `new` state long enough for FE polling
		// to catch them mid-flight.
		const processable = executions.filter(
			(e): e is RedactableExecution & { data: NonNullable<RedactableExecution['data']> } =>
				e.data !== undefined && e.data !== null,
		);
		if (processable.length === 0) return;

		await this.resolveOversizedBasePolicies(processable);

		// Only executions where policy doesn't already grant access need a scope check.
		// Shared by both the reveal and redact paths, and resolved concurrently with
		// the credential-usability check below since neither depends on the other.
		const needsCheck = processable.filter((e) => !this.policyAllowsReveal(e));
		const uniqueWorkflowIds = [...new Set(needsCheck.map((e) => e.workflowId))];

		const [revealableIds, credentialCheck] = await Promise.all([
			needsCheck.length > 0
				? this.workflowFinderService.findWorkflowIdsWithScopeForUser(
						uniqueWorkflowIds,
						options.user,
						['execution:reveal'],
					)
				: Promise.resolve(new Set<string>()),
			this.resolveCredentialInaccessibleExecutions(processable, options.user),
		]);
		const deletedCredentialAccess = await this.resolveDeletedCredentialAccess(
			credentialCheck.deleted,
			credentialCheck.deletedWithRecord,
			options.user,
		);

		// Reveal path: validate all permissions atomically before any processing.
		if (options.redactExecutionData === false) {
			// Dynamic credential executions are only revealable to the user the
			// execution ran as, and executions referencing a credential the viewer
			// cannot use are never revealable to them — the `execution:reveal`
			// scope deliberately does not bypass either check.
			for (const execution of processable) {
				if (
					this.hasDynamicCredentials(execution) &&
					!this.isOwnDynamicCredentialsExecution(execution, options.user.id)
				) {
					this.eventService.emit('execution-data-reveal-failure', {
						user: options.user,
						executionId: execution.id ?? '',
						workflowId: execution.workflowId,
						ipAddress: options.ipAddress ?? '',
						userAgent: options.userAgent ?? '',
						...loginOf(options.ctx),
						redactionPolicy: this.resolvePolicy(execution),
						rejectionReason: 'Not the executing user of a private-credential execution',
					});
					throw new ForbiddenError();
				}
				if (credentialCheck.inaccessible.has(execution)) {
					this.eventService.emit('execution-data-reveal-failure', {
						user: options.user,
						executionId: execution.id ?? '',
						workflowId: execution.workflowId,
						ipAddress: options.ipAddress ?? '',
						userAgent: options.userAgent ?? '',
						...loginOf(options.ctx),
						redactionPolicy: this.resolvePolicy(execution),
						rejectionReason: 'User cannot use a credential referenced by this execution',
					});
					throw new ForbiddenError();
				}
				// Without a record, the user an end-user credential execution ran as can reveal it.
				if (
					credentialCheck.deleted.has(execution) &&
					!deletedCredentialAccess.canReveal(execution) &&
					!(
						!credentialCheck.deletedWithRecord.has(execution) &&
						this.hasDynamicCredentials(execution) &&
						this.isOwnDynamicCredentialsExecution(execution, options.user.id)
					)
				) {
					this.eventService.emit('execution-data-reveal-failure', {
						user: options.user,
						executionId: execution.id ?? '',
						workflowId: execution.workflowId,
						ipAddress: options.ipAddress ?? '',
						userAgent: options.userAgent ?? '',
						...loginOf(options.ctx),
						redactionPolicy: this.resolvePolicy(execution),
						rejectionReason: 'User cannot reveal an execution that used a deleted credential',
					});
					throw new ForbiddenError();
				}
			}

			for (const execution of needsCheck) {
				if (
					this.hasDynamicCredentials(execution) &&
					this.isOwnDynamicCredentialsExecution(execution, options.user.id)
				) {
					// Owner of a dyncred execution skips the scope check.
					continue;
				}
				if (!revealableIds.has(execution.workflowId)) {
					// Emit audit event before throwing error
					this.eventService.emit('execution-data-reveal-failure', {
						user: options.user,
						executionId: execution.id ?? '',
						workflowId: execution.workflowId,
						ipAddress: options.ipAddress ?? '',
						userAgent: options.userAgent ?? '',
						...loginOf(options.ctx),
						redactionPolicy: this.resolvePolicy(execution),
						rejectionReason: 'User lacks execution:reveal scope for this workflow',
					});
					throw new ScopeForbiddenError(
						"You do not have permission to reveal execution data. The 'execution:reveal' scope is required.",
						{ errorCode: 'EXECUTION_REVEAL_FORBIDDEN', requiredScope: 'execution:reveal' },
						'Contact a project admin to request the required scope.',
					);
				}
			}
		}

		// Unified pipeline execution. buildPipeline excludes FullItemRedactionStrategy on the
		// reveal path (redactExecutionData === false).

		for (let i = 0; i < executions.length; i++) {
			const execution = executions[i];
			// Pre-filtered above — skip data-less rows so the strategies and
			// dynamic-credential checks below can rely on a populated payload.
			if (execution.data === undefined || execution.data === null) continue;
			const hasDynCreds = this.hasDynamicCredentials(execution);
			const isOwnDynCreds =
				hasDynCreds && this.isOwnDynamicCredentialsExecution(execution, options.user.id);
			const policyAllowsReveal = this.policyAllowsReveal(execution);
			const inaccessibleCredentialIds = credentialCheck.inaccessible.get(execution) ?? [];
			const enforceCredentialUsabilityRedaction = inaccessibleCredentialIds.length > 0;
			// Without a record, the user an end-user credential execution ran as and the
			// owner of a personal workflow saw this data before the deletion: it stays
			// visible. With a record, the recorded access already decided. A user who
			// can reveal it sees it directly when no redaction policy applies.
			const enforceDeletedCredentialRedaction =
				!enforceCredentialUsabilityRedaction &&
				credentialCheck.deleted.has(execution) &&
				(credentialCheck.deletedWithRecord.has(execution) ||
					(!isOwnDynCreds && !deletedCredentialAccess.ownsData(execution))) &&
				!(policyAllowsReveal && deletedCredentialAccess.canReveal(execution));
			const policyGrantsReveal = policyAllowsReveal || revealableIds.has(execution.workflowId);
			const userCanReveal = enforceCredentialUsabilityRedaction
				? false
				: hasDynCreds
					? isOwnDynCreds &&
						(!enforceDeletedCredentialRedaction || deletedCredentialAccess.canReveal(execution))
					: enforceDeletedCredentialRedaction
						? deletedCredentialAccess.canReveal(execution) && policyGrantsReveal
						: policyGrantsReveal;
			const enforceDynCredRedaction = hasDynCreds && !isOwnDynCreds;
			const context: RedactionContext = {
				user: options.user,
				redactExecutionData: options.redactExecutionData,
				userCanReveal,
				enforceDynCredRedaction,
				enforceCredentialUsabilityRedaction,
				inaccessibleCredentialIds,
				enforceDeletedCredentialRedaction,
				redactedBySubWorkflow: this.isRedactedBySubWorkflow(execution),
				memo: new Map(),
			};
			const pipeline = this.buildPipeline(execution, context, policyAllowsReveal);

			// `runtimeData.credentials` carries encrypted credential context that
			// must be stripped from any API response, including for the owner
			// viewing their own dyncred execution. Treat that strip as a reason
			// to clone when `keepOriginal` is set, even if no strategy applies.
			const needsCredentialStrip =
				hasDynCreds && execution.data.executionData?.runtimeData?.credentials !== undefined;

			let target = execution;
			if (options.keepOriginal) {
				const needsClone =
					needsCredentialStrip || pipeline.some((s) => s.requiresRedaction(execution, context));
				if (!needsClone) continue;
				target = structuredClone(execution);
				executions[i] = target;
			}

			for (const strategy of pipeline) {
				await strategy.apply(target, context);
			}

			if (needsCredentialStrip && target.data.executionData?.runtimeData) {
				delete target.data.executionData.runtimeData.credentials;
			}
		}

		// Emit audit events after all executions have been successfully processed.
		// Iterate over `processable` so a queued (data-undefined) row in the
		// batch doesn't trip `resolvePolicy`. There is nothing to "reveal" on
		// a row that carries no payload, so its omission from the audit trail
		// matches reality — the API response for that entry has `data: null`.
		if (options.redactExecutionData === false) {
			for (const execution of processable) {
				this.eventService.emit('execution-data-revealed', {
					user: options.user,
					executionId: execution.id ?? '',
					workflowId: execution.workflowId,
					ipAddress: options.ipAddress ?? '',
					userAgent: options.userAgent ?? '',
					...loginOf(options.ctx),
					redactionPolicy: this.resolvePolicy(execution),
				});
			}
		}
	}

	/**
	 * Constructs the ordered strategy pipeline for this execution.
	 *
	 * - `FullItemRedactionStrategy` is included when items should be cleared:
	 *   explicit redact (`redactExecutionData === true`), policy=all, or
	 *   policy=non-manual on a non-manual execution mode, or dynamic credentials,
	 *   or a credential the viewer cannot use, or a deleted credential.
	 *   It is never included on the reveal path (`redactExecutionData === false`).
	 *
	 * Note: `NodeDefinedFieldRedactionStrategy` (node-declared `sensitiveOutputFields`)
	 * is intentionally not wired in here. The previous always-on behaviour broke
	 * partial/single-step execution because the FE replays the redacted push payload
	 * back to the server, and is being redesigned. Re-introduce only after the
	 * product approach (per-workflow gating + partial-run rehydration) is settled.
	 */
	private buildPipeline(
		execution: RedactableExecution,
		context: RedactionContext,
		policyAllowsReveal: boolean,
	): IExecutionRedactionStrategy[] {
		const pipeline: IExecutionRedactionStrategy[] = [];

		const policy = this.resolvePolicy(execution);
		const shouldClearItems =
			context.redactExecutionData !== false &&
			(context.redactExecutionData === true ||
				context.enforceDynCredRedaction ||
				context.enforceCredentialUsabilityRedaction ||
				context.enforceDeletedCredentialRedaction ||
				(!policyAllowsReveal &&
					(policy === 'all' ||
						(policy === 'non-manual' && !MANUAL_MODES.has(execution.mode)) ||
						(policy === 'manual-only' && MANUAL_MODES.has(execution.mode)))));

		if (shouldClearItems) {
			pipeline.push(this.fullItemRedactionStrategy);
		}

		return pipeline;
	}

	/**
	 * Batched check for whether the viewer can use every credential each
	 * execution's workflow references, independent of dynamic credentials.
	 *
	 * Returns the subset of `executions` that reference at least one credential
	 * the viewer cannot use. Such executions must always be redacted with
	 * canReveal = false — mirroring the dynamic-credentials rule, neither an
	 * `execution:reveal` scope nor an instance-wide `credential:use` scope (e.g.
	 * Owner/Admin) grants a bypass: `ignoreGlobalUseScope` asks for the viewer's
	 * actual personal access to each credential, the same question a colleague
	 * with no elevated scopes would be asked. The owner and admins are implicit
	 * members of every team project, so credentials shared with a team project
	 * count for them, and credentials that only a personal project holds do not.
	 * See-only roles (project viewer) count too: seeing output is not using a credential.
	 *
	 * One exception follows the run check: in a workflow of their own personal
	 * project, a viewer with an instance-wide `credential:use` may run any
	 * credential, so its own nodes' credentials are checked with that scope.
	 * Credentials that sub-workflows reported still need the viewer's own access,
	 * unless a team project owns them and only a call of a stored sub-workflow
	 * reported them: the sub-workflow decides what data it returns.
	 *
	 * Deleted credentials are returned apart, in `deleted`: nobody can use them.
	 * A deleted credential that the viewer could use, by the access recorded at its
	 * deletion, is not in either set. `deletedWithRecord` holds the executions with a
	 * recorded deleted credential that the viewer could not use.
	 */
	private async resolveCredentialInaccessibleExecutions(
		executions: RedactableExecution[],
		user: User,
	): Promise<{
		inaccessible: Map<RedactableExecution, string[]>;
		deleted: Set<RedactableExecution>;
		deletedWithRecord: Set<RedactableExecution>;
	}> {
		const inaccessible = new Map<RedactableExecution, string[]>();
		const deleted = new Set<RedactableExecution>();
		const deletedWithRecord = new Set<RedactableExecution>();
		const credentialIdsByExecution = new Map<
			RedactableExecution,
			{ own: string[]; reported: string[]; fromStoredSubWorkflows: Set<string> }
		>();
		for (const execution of executions) {
			const runData = execution.data.resultData?.runData;
			const own = [
				...new Set(
					this.credentialsPermissionChecker.getCredentialIdsForNodes(execution.workflowData.nodes),
				),
			];
			// What sub-workflows reported onto the calling nodes' tasks: their output is embedded here.
			// A credential that an own node also uses follows the own-node rule: the viewer already
			// sees its data in that node, so the same credential in a sub-workflow adds no access.
			const reported = [...new Set(runDataUsedCredentialIds(runData))].filter(
				(id) => !own.includes(id),
			);
			if (own.length === 0 && reported.length === 0) continue;
			const fromStoredSubWorkflows =
				reported.length > 0
					? this.storedSubWorkflowCredentialIds(execution.workflowData.nodes, runData)
					: new Set<string>();
			credentialIdsByExecution.set(execution, { own, reported, fromStoredSubWorkflows });
		}
		if (credentialIdsByExecution.size === 0) return { inaccessible, deleted, deletedWithRecord };

		const candidateIds = [
			...new Set(
				[...credentialIdsByExecution.values()].flatMap(({ reported, fromStoredSubWorkflows }) =>
					reported.filter((id) => fromStoredSubWorkflows.has(id)),
				),
			),
		];
		const [ownWorkflowIds, teamOwnedIds] = await Promise.all([
			this.findWorkflowsUsingAnyCredential([...credentialIdsByExecution.keys()], user),
			this.credentialsPermissionChecker.findTeamOwnedCredentialIds(candidateIds),
		]);
		for (const ids of credentialIdsByExecution.values()) {
			ids.reported = ids.reported.filter(
				(id) => !(ids.fromStoredSubWorkflows.has(id) && teamOwnedIds.has(id)),
			);
		}

		const ownAccessIds = new Set<string>();
		const globalUseIds = new Set<string>();
		for (const [execution, { own, reported }] of credentialIdsByExecution) {
			const ownNodeIds = ownWorkflowIds.has(execution.workflowId) ? globalUseIds : ownAccessIds;
			for (const id of own) ownNodeIds.add(id);
			for (const id of reported) ownAccessIds.add(id);
		}

		const [inaccessibleToOwnAccess, inaccessibleToGlobalUse] = await Promise.all([
			this.resolveInaccessible(user, ownAccessIds, { ignoreGlobalUseScope: true }),
			this.resolveInaccessible(user, globalUseIds, { ignoreGlobalUseScope: false }),
		]);

		for (const [execution, { own, reported }] of credentialIdsByExecution) {
			const ownCheck = ownWorkflowIds.has(execution.workflowId)
				? inaccessibleToGlobalUse
				: inaccessibleToOwnAccess;
			const inaccessibleIds = [
				...own.filter((id) => ownCheck.inaccessible.has(id)),
				...reported.filter((id) => inaccessibleToOwnAccess.inaccessible.has(id)),
			];
			if (inaccessibleIds.length > 0) inaccessible.set(execution, inaccessibleIds);
			if (
				own.some((id) => ownCheck.deleted.has(id)) ||
				reported.some((id) => inaccessibleToOwnAccess.deleted.has(id))
			) {
				deleted.add(execution);
			}
			if (
				own.some((id) => ownCheck.recorded.has(id)) ||
				reported.some((id) => inaccessibleToOwnAccess.recorded.has(id))
			) {
				deletedWithRecord.add(execution);
			}
		}
		return { inaccessible, deleted, deletedWithRecord };
	}

	/**
	 * Access to the executions that used a deleted credential:
	 * - `ownsData`: the workflow lives in the viewer's personal project. For a
	 *   credential deleted without a record, they were the only user who could see
	 *   that data, so it is not redacted for them.
	 * - `canReveal`: the viewer holds {@link DELETED_CREDENTIAL_REVEAL_SCOPE}, or owns
	 *   the data and no recorded credential says otherwise. When no redaction policy
	 *   applies, such a viewer sees the data without a reveal.
	 * Looks nothing up when no execution used a deleted credential.
	 */
	private async resolveDeletedCredentialAccess(
		deleted: Set<RedactableExecution>,
		deletedWithRecord: Set<RedactableExecution>,
		user: User,
	): Promise<{
		ownsData: (execution: RedactableExecution) => boolean;
		canReveal: (execution: RedactableExecution) => boolean;
	}> {
		if (deleted.size === 0) return { ownsData: () => false, canReveal: () => false };

		const workflowIds = [...new Set([...deleted].map((e) => e.workflowId))];
		const owned = await Promise.all(
			workflowIds.map(
				async (workflowId) =>
					[workflowId, await this.ownsPersonalHomeProject(user, workflowId)] as const,
			),
		);
		const ownWorkflowIds = new Set(owned.filter(([, isOwn]) => isOwn).map(([id]) => id));
		const hasRevealScope = hasGlobalScope(user, DELETED_CREDENTIAL_REVEAL_SCOPE);

		const ownsData = (execution: RedactableExecution) => ownWorkflowIds.has(execution.workflowId);
		return {
			ownsData,
			canReveal: (execution) =>
				hasRevealScope || (!deletedWithRecord.has(execution) && ownsData(execution)),
		};
	}

	/** True when the workflow lives in a personal project that `user` owns. */
	private async ownsPersonalHomeProject(user: User, workflowId: string): Promise<boolean> {
		let homeProject: Project;
		try {
			homeProject = await this.ownershipService.getWorkflowProjectCached(workflowId);
		} catch (error) {
			// A workflow without a home project has no personal owner.
			if (isEntityNotFoundError(error)) return false;
			throw error;
		}
		if (homeProject.type !== 'personal') return false;
		const owner = await this.ownershipService.getPersonalProjectOwnerCached(homeProject.id);
		return owner?.id === user.id;
	}

	/** The workflows among `executions` in which `user` may use any credential, as a run allows. */
	private async findWorkflowsUsingAnyCredential(
		executions: RedactableExecution[],
		user: User,
	): Promise<Set<string>> {
		const workflowIds = [...new Set(executions.map((e) => e.workflowId))];
		const results = await Promise.all(
			workflowIds.map(
				async (workflowId) =>
					[
						workflowId,
						await this.credentialsPermissionChecker.usesAnyCredentialInOwnWorkflow(
							user,
							workflowId,
						),
					] as const,
			),
		);
		return new Set(results.filter(([, usesAny]) => usesAny).map(([workflowId]) => workflowId));
	}

	private async resolveInaccessible(
		user: User,
		credentialIds: Set<string>,
		options: { ignoreGlobalUseScope: boolean },
	): Promise<{ inaccessible: Set<string>; deleted: Set<string>; recorded: Set<string> }> {
		if (credentialIds.size === 0) {
			return { inaccessible: new Set(), deleted: new Set(), recorded: new Set() };
		}
		// Seeing the output of a run is not using the credential, so a see-only role counts.
		// Live and deleted credentials get the same options.
		const usability = { ...options, excludeSeeOnlyRoles: false };
		const { inaccessible, deleted } =
			await this.credentialsPermissionChecker.partitionInaccessibleCredentialIdsForUser(
				user,
				[...credentialIds],
				usability,
			);
		if (deleted.length === 0) {
			return { inaccessible: new Set(inaccessible), deleted: new Set(), recorded: new Set() };
		}

		// A deleted credential with a record keeps the access it had: one the user could
		// use does not hide the data.
		const { recorded, usable } =
			await this.credentialsPermissionChecker.findDeletedCredentialAccessForUser(
				user,
				deleted,
				usability,
			);
		const unusableDeleted = deleted.filter((id) => !usable.has(id));
		return {
			inaccessible: new Set(inaccessible),
			deleted: new Set(unusableDeleted),
			recorded: new Set(unusableDeleted.filter((id) => recorded.has(id))),
		};
	}

	/**
	 * Returns true when the execution resolved a dynamic credential, or its
	 * workflow references one. Such executions must always be redacted with
	 * canReveal = false.
	 *
	 * Two signals, either sufficient:
	 * - the per-node `usedDynamicCredentials` runData flag, set only after a node
	 *   resolves a private credential at runtime;
	 * - the `usesDynamicCredentials` context flag, stamped at execution start when
	 *   the workflow references a private credential. This covers a run that
	 *   failed or stopped before the credential node ran, where no runData flag
	 *   exists, so a failed/partial run redacts consistently with a successful one.
	 *
	 * Presence of encrypted credential context (`runtimeData.credentials`) is not
	 * used: it is established for every identity-context run, including ordinary
	 * manual runs that use no private credential.
	 */
	private hasDynamicCredentials(execution: RedactableExecution): boolean {
		return (
			runDataUsedDynamicCredentials(execution.data.resultData?.runData) ||
			execution.data.executionData?.runtimeData?.usesDynamicCredentials === true
		);
	}

	/**
	 * Returns true when the requesting user is the one the execution ran as.
	 * Used to grant the executing user access to their own data on executions
	 * that resolved private credentials, where everyone else is still redacted.
	 *
	 * Reads `runtimeData.executedByUserId`, set during credential resolution to
	 * the n8n user a dynamic credential resolved to (covers both manual and
	 * chat-hub runs). It is absent when the resolved identity isn't an n8n user
	 * (external Slack/OAuth resolvers) or when no dynamic credential resolved, so
	 * `undefined` will never strict-equal the requester's id: a single comparison
	 * covers both the "no attributable user" and "different user" cases, falling
	 * back to the redacted-for-everyone default.
	 */
	private isOwnDynamicCredentialsExecution(
		execution: RedactableExecution,
		userId: string,
	): boolean {
		return execution.data.executionData?.runtimeData?.executedByUserId === userId;
	}

	/**
	 * Returns true when the resolved redaction policy inherently allows everyone to access
	 * unredacted data — i.e. the policy would not have redacted the execution in the first
	 * place.  The two cases are:
	 *   - policy === 'none': redaction is completely disabled.
	 *   - policy === 'non-manual' AND the execution mode is manual: manual executions are
	 *     exempt from this policy, so the data is still accessible to all.
	 */
	private policyAllowsReveal(execution: RedactableExecution): boolean {
		return this.policyAllowsMode(this.resolvePolicy(execution), execution.mode);
	}

	private policyAllowsMode(
		policy: WorkflowSettings.RedactionPolicy,
		mode: WorkflowExecuteMode,
	): boolean {
		return (
			policy === 'none' ||
			(policy === 'non-manual' && MANUAL_MODES.has(mode)) ||
			(policy === 'manual-only' && !MANUAL_MODES.has(mode))
		);
	}

	/**
	 * The credentials that calls of stored sub-workflows reported, and no call with
	 * another `source` (an inline workflow or an expression) also reported. A node
	 * without `source`, such as an AI Agent, only repeats what its tools reported.
	 */
	private storedSubWorkflowCredentialIds(
		nodes: INode[],
		runData: IRunData | undefined,
	): Set<string> {
		const stored = new Set<string>();
		const other = new Set<string>();
		for (const node of nodes) {
			const tasks = runData?.[node.name];
			if (!tasks) continue;
			const source = node.parameters?.source;
			const isStoredCall =
				SUB_WORKFLOW_CALLER_NODE_TYPES.has(node.type) && (source ?? 'database') === 'database';
			if (!isStoredCall && source === undefined) continue;
			const target = isStoredCall ? stored : other;
			for (const id of runDataUsedCredentialIds({ [node.name]: tasks })) target.add(id);
		}
		return new Set([...stored].filter((id) => !other.has(id)));
	}

	/**
	 * Returns true when the execution's own policy does not redact its mode, but the
	 * channels its sub-workflows reported do. Drives the `sub_workflow_redaction_policy`
	 * reason, so the user can see why the data is redacted.
	 */
	private isRedactedBySubWorkflow(execution: RedactableExecution): boolean {
		if (!this.licenseState.isDataRedactionLicensed()) return false;
		return (
			this.policyAllowsMode(this.resolveBasePolicy(execution), execution.mode) &&
			!this.policyAllowsMode(this.resolvePolicy(execution), execution.mode)
		);
	}

	/**
	 * Resolves the effective redaction policy for an execution: its own policy (see
	 * {@link resolveBasePolicy}) combined, strictest per channel, with the channels its
	 * sub-workflows reported (`runtimeData.subWorkflowRedaction`). The execution keeps a
	 * copy of each sub-workflow's output, so it redacts at least what they redact.
	 * Returns 'none' when the data-redaction license is not active, so that user-configured
	 * policies are not applied without the license.
	 */
	private resolvePolicy(execution: RedactableExecution): WorkflowSettings.RedactionPolicy {
		if (!this.licenseState.isDataRedactionLicensed()) return 'none';

		const policy = this.resolveBasePolicy(execution);
		const reported = execution.data.executionData?.runtimeData?.subWorkflowRedaction;
		if (!reported?.production && !reported?.manual) return policy;

		return channelsToPolicy(mergeRedactionChannels(policyToChannels(policy), reported));
	}

	/**
	 * An oversized execution is read without its run data, so the policy captured at
	 * run time (`runtimeData.redaction`) is not available. Its `customData` is still
	 * returned. For these executions, use the strictest of the stored workflow
	 * settings, the current workflow settings and the current instance floor.
	 * A blob-stored execution has no stored settings, so it is always redacted.
	 */
	private async resolveOversizedBasePolicies(executions: RedactableExecution[]): Promise<void> {
		if (!this.licenseState.isDataRedactionLicensed()) return;

		const oversized = executions.filter(
			(e) => e.dataTooLargeToDisplay && !e.data.executionData?.runtimeData?.redaction,
		);
		if (oversized.length === 0) return;

		const floor = await this.instanceRedactionEnforcementService.get();
		const floorChannels = { production: floor !== 'off', manual: floor === 'all' };

		const workflowIds = [...new Set(oversized.map((e) => e.workflowId))];
		const currentSettings = new Map(
			await Promise.all(
				workflowIds.map(
					async (id) => [id, await this.workflowRepository.findSettings(id)] as const,
				),
			),
		);

		for (const execution of oversized) {
			// A blob-stored execution is read with a stub instead of its workflow snapshot,
			// so the policy from run time is not known. Redact it.
			if (execution.storedAt && execution.storedAt !== 'db') {
				this.oversizedBasePolicies.set(execution, 'all');
				continue;
			}

			const stored = policyToChannels(execution.workflowData.settings?.redactionPolicy ?? 'none');
			const current = policyToChannels(
				currentSettings.get(execution.workflowId)?.redactionPolicy ?? 'none',
			);
			const channels = mergeRedactionChannels(
				mergeRedactionChannels(floorChannels, stored),
				current,
			);
			// `channelsToPolicy` turns manual-only channels into 'all'. Keep a legacy
			// `manual-only` setting as it is, so production runs stay unredacted.
			const policy =
				!channels.production && channels.manual ? 'manual-only' : channelsToPolicy(channels);
			this.oversizedBasePolicies.set(execution, policy);
		}
	}

	/**
	 * Resolves the execution's own redaction policy.
	 *
	 * Prefers the snapshot captured in `runtimeData.redaction` at execution time. That snapshot
	 * is versioned: V2 stores per-channel booleans (reconstructed into the policy enum), while
	 * V1 (older executions) stores the policy enum directly. An oversized execution without the
	 * snapshot uses the policy from {@link resolveOversizedBasePolicies}. Other executions fall
	 * back to `workflowData.settings` (captured before runtime snapshots existed), then 'none'.
	 */
	private resolveBasePolicy(execution: RedactableExecution): WorkflowSettings.RedactionPolicy {
		const redaction = execution.data.executionData?.runtimeData?.redaction;

		if (redaction?.version === 2) {
			return channelsToPolicy({ production: redaction.production, manual: redaction.manual });
		}

		if (redaction?.policy) return redaction.policy;

		return (
			this.oversizedBasePolicies.get(execution) ??
			execution.workflowData.settings?.redactionPolicy ??
			'none'
		);
	}
}
