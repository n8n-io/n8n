import { parseExecutionBlockCauses, UpdateWorkflowHistoryVersionDto } from '@n8n/api-types';
import type {
	CallableSubworkflowsResponse,
	CustomFieldValuesInput,
	ListCallableSubworkflowsQueryDto,
	WorkflowExecutionBlockCause,
	WorkflowExecutionBlockCounts,
	WorkflowListPublicationStatus,
} from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import {
	EventService,
	ExecutionBlockedWorkflowsProviderProxy,
	ProjectScopeService,
	RoleService,
	WorkflowMutationHooksProxy,
	WorkflowPublishGuardProxy,
	WorkflowVersionedSettingsService,
	loginOf,
	type ExecutionBlockedWorkflowIds,
} from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type {
	User,
	ListQueryDb,
	Project,
	PublishHistoryScope,
	WorkflowFolderUnionFull,
	WorkflowHistory,
	OperationContext,
	WorkflowSharingOptions,
} from '@n8n/db';
import {
	isStringArray,
	SharedWorkflow,
	TransactionRunner,
	WorkflowEntity,
	FolderRepository,
	WorkflowTagMappingRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
	WorkflowPublishHistoryRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationReason,
	WorkflowPublishedVersionRepository,
	ProjectRepository,
} from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { PolicyCleared } from '@n8n/decorators';
import type { ApiKeyScope, Scope } from '@n8n/permissions';
import { hasGlobalScope } from '@n8n/permissions';
import type { EntityManager } from '@n8n/typeorm';
import { In, QueryFailedError } from '@n8n/typeorm';
import type { QueryDeepPartialEntity } from '@n8n/typeorm/query-builder/QueryPartialEntity';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import isEqual from 'lodash/isEqual';
import pick from 'lodash/pick';
import type {
	INode,
	INodes,
	IWorkflowSettings,
	JsonValue,
	IConnections,
	VersionedWorkflowSettings,
} from 'n8n-workflow';
import {
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	PROJECT_ROOT,
	Workflow,
	applyVersionedSettings,
	assert,
	calculateWorkflowChecksum,
	compareWorkflowSettings,
	pickVersionedSettings,
	versionedSettingsEqual,
} from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { staticErrorWorkflowId } from './error-workflow-id';
import {
	ErrorWorkflowValidationService,
	type ErrorWorkflowProblem,
} from './error-workflow-validation.service';
import { DeprecatedNodesValidationService } from './deprecated-nodes-validation.service';
import { WorkflowPublicationNotifier } from './publication/workflow-publication-notifier';
import { WorkflowPublicationStatusService } from './publication/workflow-publication-status.service';
import { NodeGroupRulesFlagGate } from './node-group-rules-flag-gate';

import { getEnabledTriggerNodes } from './triggers/enabled-trigger-nodes';
import {
	assertWorkflowImportRoot,
	getErrorDescription,
	getErrorNodeId,
	getRequiredRedactionScopes,
	getWorkflowProjectDetailsSafe,
} from './utils';
import { WorkflowFinderService } from './workflow-finder.service';
import {
	savesDisposableVersions,
	WorkflowHistoryService,
} from './workflow-history/workflow-history.service';

import { WorkflowValidationService } from './workflow-validation.service';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { FolderNotFoundError } from '@/errors/folder-not-found.error';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { WorkflowActivationBadRequestError } from '@/errors/response-errors/workflow-activation-bad-request.error';
import { WorkflowDeactivationBadRequestError } from '@/errors/response-errors/workflow-deactivation-bad-request.error';
import { WorkflowPublishForbiddenError } from '@/errors/response-errors/workflow-publish-forbidden.error';
import { WorkflowValidationError } from '@/errors/response-errors/workflow-validation.error';
import { TriggerCredentialAccessError } from '@/errors/trigger-credential-access.error';
import { WorkflowHistoryVersionNotFoundError } from '@/errors/workflow-history-version-not-found.error';
import type { SystemDeactivationReason, WorkflowActionSource } from '@/events/maps/relay.event-map';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExternalHooks, toWorkflowLifecycleHookActor } from '@/external-hooks';
import { validateEntity } from '@/generic-helpers';
import { RedactionEnforcementService } from '@/modules/redaction/redaction-enforcement.service';
import { WorkflowIndexService } from '@/modules/workflow-index/workflow-index.service';
import { NodeTypes } from '@/node-types';
import { userHasScopes } from '@/permissions.ee/check-access';
import { enforceWorkflowPublishPolicy } from '@/policy/enforce-workflow-publish';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { PublicApiCaller, PublicApiClient } from '@/public-api/public-api-client';
import type { ListQuery } from '@/requests';
import { hasSharing } from '@/requests';
import { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';
import { WorkflowScheduledJobOwner } from '@/scheduling/workflow-scheduled-job-owner';
import { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';
import { OwnershipService } from '@/services/ownership.service';
import { ProjectService } from '@/services/project.service.ee';

import { TagService } from '@/services/tag.service';
import { toUserLike } from '@/utils/to-user-like';
import { WEBHOOK_CONFLICT_MESSAGE } from '@/webhooks/constants';
import { WebhookService } from '@/webhooks/webhook.service';
import { getBase as getWorkflowExecutionData } from '@/workflow-execute-additional-data';
import type { WorkflowTamperingBatch } from './workflow.service.ee';
import * as WorkflowHelpers from '@/workflow-helpers';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';

/** Internal rollback vehicle for `publishAsSystem`'s guarded transaction; never escapes it. */
class SystemPublishSupersededError extends Error {}

/** The API-key scope a caller needs to put a version live, whether directly or by saving. */
const PUBLISH_API_KEY_SCOPE: ApiKeyScope = 'workflow:activate';

/** What `getMany` should enrich or scope beyond the plain list query. */
export type GetManyOptions = {
	includeScopes?: boolean;
	includeFolders?: boolean;
	onlySharedWithMe?: boolean;
	/** Attach the list publication badge; only the workflow list UI wants this. */
	includePublicationStatus?: boolean;
	includeCustomFields?: boolean;
	requiredScopes?: Scope[];
};

/** The causes of the "Won't execute" filter that the list request selects, and their queries. */
type ExecutionBlockedSelection = {
	causes: WorkflowExecutionBlockCause[];
	queries: ExecutionBlockedWorkflowIds;
};

/** The selected causes that can match a workflow. */
const matchableCauses = ({ causes, queries }: ExecutionBlockedSelection) =>
	causes.filter((cause) => queries.byCause[cause]);

/**
 * The counts of each cause when one cause or no cause can match: that cause has the count of
 * the list, and each cause without a query has 0.
 */
function countsFromListCount(
	{ causes, queries }: ExecutionBlockedSelection,
	count: number,
): WorkflowExecutionBlockCounts {
	return Object.fromEntries(causes.map((cause) => [cause, queries.byCause[cause] ? count : 0]));
}

type WorkflowUpdateOptions = {
	tagIds?: string[];
	parentFolderId?: string;
	forceSave?: boolean;
	publicApi?: PublicApiCaller;
	publishIfActive?: boolean;
	/** Scopes of the API key behind this call; omitted when the caller is not key-authenticated. */
	apiKeyScopes?: readonly string[];
	aiBuilderAssisted?: boolean;
	expectedChecksum?: string;
	autosaved?: boolean;
	source?: WorkflowActionSource;
	versionName?: string;
	versionDescription?: string;
	/** Allows a package import to update archived content. */
	allowArchivedUpdate?: boolean;
	/** Skips the settings.errorWorkflow check for a package import. */
	allowUnresolvedErrorWorkflow?: boolean;
	/** The history version this update restores, so its nodes keep their credentials. */
	restoredFromVersionId?: string;
	/** What happens when a read-only node has edits. `restore` keeps the stored node `reject` fails the save. */
	readOnlyNodeEdits?: 'restore' | 'reject';
	/** Node fields the caller's payload never carries. The credential guard strips these when comparing with a saved node. */
	unsentNodeFields?: readonly string[];
	/**
	 * Credential ids that a package import leaves unresolved. A node can reference one of them
	 * while this instance holds no credential with the id.
	 */
	allowMissingCredentialIds?: ReadonlySet<string>;
	/** The version-scoped settings of a restored version, such as its engine. */
	restoredVersionSettings?: VersionedWorkflowSettings;
	/** Written in the transaction of the workflow write. Does not change `versionId`. */
	customFields?: CustomFieldValuesInput;
};

type ActivateWorkflowOptions = {
	versionId?: string;
	name?: string;
	description?: string;
	expectedChecksum?: string;
	source?: WorkflowActionSource;
	publicApi?: PublicApiCaller;
	publishHistory?: PublishHistoryScope;
};

export type ImportPublicationResult = { workflow: WorkflowEntity; error?: Error };

export type PreparedWorkflowUpdate = {
	user: User;
	previousWorkflow: WorkflowEntity;
	workflow: WorkflowEntity;
	changes: WorkflowEntity;
	updatePayload: QueryDeepPartialEntity<WorkflowEntity>;
	cleared: PolicyCleared<'workflowSave'>;
	saveNewVersion: boolean;
	versionIdToPublish: string | null;
	settingsChanged: boolean;
	/** The caller's context, for the audit events after the save. */
	ctx: OperationContext;
	options: WorkflowUpdateOptions &
		Required<
			Pick<WorkflowUpdateOptions, 'autosaved' | 'source' | 'publicApi' | 'aiBuilderAssisted'>
		>;
};

@Service()
export class WorkflowService {
	constructor(
		private readonly logger: Logger,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowTagMappingRepository: WorkflowTagMappingRepository,
		private readonly ownershipService: OwnershipService,
		private readonly tagService: TagService,
		private readonly workflowHistoryService: WorkflowHistoryService,
		private readonly externalHooks: ExternalHooks,
		private readonly activeWorkflowManager: ActiveWorkflowManager,
		private readonly roleService: RoleService,
		private readonly projectService: ProjectService,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly eventService: EventService,
		private readonly globalConfig: GlobalConfig,
		private readonly folderRepository: FolderRepository,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly workflowPublishHistoryRepository: WorkflowPublishHistoryRepository,
		private readonly outboxRepository: WorkflowPublicationOutboxRepository,
		private readonly workflowValidationService: WorkflowValidationService,
		private readonly nodeTypes: NodeTypes,
		private readonly webhookService: WebhookService,
		private readonly licenseState: LicenseState,
		private readonly projectRepository: ProjectRepository,
		private readonly redactionEnforcementService: RedactionEnforcementService,
		private readonly workflowPublicationNotifier: WorkflowPublicationNotifier,
		private readonly workflowScheduledJobOwner: WorkflowScheduledJobOwner,
		private readonly durableJobProvisioner: DurableJobProvisioner,
		private readonly workflowPublishedVersionRepository: WorkflowPublishedVersionRepository,
		private readonly workflowHookContextService: WorkflowHookContextService,
		private readonly workflowPublishGuard: WorkflowPublishGuardProxy,
		private readonly workflowMutationHooks: WorkflowMutationHooksProxy,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly workflowPublicationStatusService: WorkflowPublicationStatusService,
		private readonly nodeGroupRulesFlagGate: NodeGroupRulesFlagGate,
		private readonly errorWorkflowValidationService: ErrorWorkflowValidationService,
		private readonly executionBlockedWorkflowsProvider: ExecutionBlockedWorkflowsProviderProxy,
		private readonly deprecatedNodesValidationService: DeprecatedNodesValidationService,
		private readonly projectScopeService: ProjectScopeService,
		private readonly workflowIndexService: WorkflowIndexService,
		private readonly WorkflowVersionedSettingsService: WorkflowVersionedSettingsService,
		private readonly customFieldValues: CustomFieldValuesProxyService,
		private readonly txRunner: TransactionRunner,
	) {}

	/**
	 * Rejects a write that points `settings.errorWorkflow` at a workflow the
	 * acting user may not link to, or one that could never handle the failure.
	 *
	 * Only a *changed* reference is checked: the setting is unversioned and takes
	 * effect on the next failure, so this is the one moment authorization can be
	 * applied — but re-checking an unchanged value would make a workflow whose
	 * handler was since archived or restricted impossible to save at all.
	 *
	 * This is a check on *authoring* a reference (UI, API, MCP), which is why a
	 * package import opts out with `allowUnresolvedErrorWorkflow`. An import writes
	 * package content whose references it rebinds itself, and mid-import none of
	 * these four problems is decidable: the handler may be created later in the same
	 * apply loop, it is published only by the package-wide sweep that runs after every
	 * write, and its own `callerIds` are rebound as part of that same content. Nor
	 * would enforcing it here buy anything — the create path has no such check, so a
	 * package reaches the same end state by importing the parent as a new workflow.
	 */
	private async assertErrorWorkflowChangeAllowed(
		user: User,
		workflowId: string,
		currentSettings: IWorkflowSettings | undefined,
		updateSettings: IWorkflowSettings | undefined,
	) {
		const currentId = staticErrorWorkflowId(currentSettings?.errorWorkflow);
		// Settings merge on update, so an absent key keeps the current reference.
		const nextId =
			updateSettings?.errorWorkflow === undefined
				? currentId
				: staticErrorWorkflowId(updateSettings.errorWorkflow);
		if (!nextId) return;

		const engineType = updateSettings?.engineType ?? currentSettings?.engineType;
		const changesReference = nextId !== currentId;
		// A switch to engine v2 can break a reference that was usable.
		const switchesToV2 = engineType === 'v2' && currentSettings?.engineType !== 'v2';
		if (!changesReference && !switchesToV2) return;

		const problem = await this.errorWorkflowValidationService.findProblem({
			errorWorkflowId: nextId,
			parentWorkflowId: workflowId,
			parentEngineType: engineType,
			user,
		});

		// For an unchanged reference, only the engine problem blocks, so a stale reference stays saveable.
		if (!problem || (!changesReference && problem.reason !== 'engine-mismatch')) return;

		this.logger.warn('Rejected an error workflow reference the user may not set', {
			workflowId,
			errorWorkflowId: nextId,
			userId: user.id,
			reason: problem.reason,
		});

		// `not-found` covers "no such workflow" and "you cannot read it" alike, so
		// the message must not distinguish them — telling them apart would turn
		// this into a probe for workflow ids outside the user's projects.
		const messages: Record<ErrorWorkflowProblem['reason'], string> = {
			'not-found': 'The selected error workflow does not exist or you do not have access to it.',
			'not-published': 'The selected error workflow has no published version.',
			'no-error-trigger':
				'The published version of the selected error workflow has no active Error Trigger node.',
			'caller-policy':
				'The selected error workflow does not allow this workflow to call it. Update its "This workflow can be called by" setting.',
			'engine-mismatch':
				'The selected error workflow runs on engine v1. A workflow on engine v2 can only use an error workflow on engine v2.',
		};

		throw new BadRequestError(messages[problem.reason]);
	}

	async getMany(
		user: User,
		options?: ListQuery.Options,
		{
			includeScopes = false,
			includeFolders = false,
			onlySharedWithMe = false,
			includePublicationStatus = false,
			includeCustomFields = false,
			requiredScopes = ['workflow:read'],
		}: GetManyOptions = {},
	) {
		let count;
		let workflows;
		let workflowsAndFolders: WorkflowFolderUnionFull[] = [];
		let isPersonalProject = false;
		let personalProjectOwnerId: string | null = null;

		if (options?.filter?.projectId) {
			const project = await this.projectRepository.findOneBy({
				id: options.filter.projectId as string,
			});
			if (!project) {
				return { workflows: [], count: 0 };
			}
			isPersonalProject = project.type === 'personal';
			personalProjectOwnerId = project.creatorId;
		}

		// Prepare sharing options for the subquery
		const sharingOptions: WorkflowSharingOptions = {};

		if (isPersonalProject && personalProjectOwnerId) {
			if (personalProjectOwnerId !== user.id && !hasGlobalScope(user, 'workflow:read')) {
				return { workflows: [], count: 0 };
			}
			sharingOptions.isPersonalProject = true;
			sharingOptions.personalProjectOwnerId = personalProjectOwnerId;
		} else if (onlySharedWithMe) {
			sharingOptions.onlySharedWithMe = true;
		} else {
			// Get roles from scopes
			const projectRoles = await this.roleService.rolesWithScope('project', requiredScopes);
			const workflowRoles = await this.roleService.rolesWithScope('workflow', requiredScopes);
			sharingOptions.scopes = requiredScopes;
			sharingOptions.projectRoles = projectRoles;
			sharingOptions.workflowRoles = workflowRoles;
		}

		const executionBlocked = await this.resolveExecutionBlockedWorkflowIds(options);
		const filteredOptions = options && {
			...options,
			filter: await this.customFieldValues.listFilter(options.filter),
		};
		const listOptions =
			executionBlocked === undefined
				? filteredOptions
				: { ...filteredOptions, workflowIdsIn: executionBlocked.queries.anyCause };
		let executionBlockedCounts: WorkflowExecutionBlockCounts | undefined;

		// Use the new subquery-based repository methods
		// The folder branch does not count each "Won't execute" cause. The workflows list does not
		// request folders when this filter is on, so the callout never needs these counts here.
		if (includeFolders) {
			// `null` means global access, so the folder half stays unrestricted.
			const folderProjectIds = await this.projectScopeService.getProjectIds(user, ['folder:list']);

			[workflowsAndFolders, count] =
				await this.workflowRepository.getWorkflowsAndFoldersWithCountWithSharingSubquery(
					user,
					sharingOptions,
					listOptions,
					folderProjectIds ?? undefined,
				);

			workflows = workflowsAndFolders.filter((wf) => wf.resource === 'workflow');
		} else {
			// With one matchable cause or none, the count of the list gives each count.
			const countEachCause =
				executionBlocked !== undefined && matchableCauses(executionBlocked).length > 1;
			const [list, counts] = await Promise.all([
				this.workflowRepository.getManyAndCountWithSharingSubquery(
					user,
					sharingOptions,
					listOptions,
				),
				countEachCause
					? this.countEachExecutionBlockCause(user, sharingOptions, listOptions, executionBlocked)
					: undefined,
			]);
			({ workflows, count } = list);
			if (executionBlocked) {
				executionBlockedCounts = counts ?? countsFromListCount(executionBlocked, count);
			}
		}

		/*
			Since we're filtering using project ID as part of the relation,
			we end up filtering out all the other relations, meaning that if
			it's shared to a project, it won't be able to find the home project.
			To solve this, we have to get all the relation now, even though
			we're deleting them later.
		*/
		if (hasSharing(workflows)) {
			workflows = await this.processSharedWorkflows(workflows, options);
		}

		if (includeScopes) {
			workflows = await this.addUserScopes(workflows, user);
		}

		this.cleanupSharedField(workflows);

		if (includeCustomFields) {
			workflows = await this.customFieldValues.addTo<(typeof workflows)[number]>(
				'workflow',
				workflows,
			);
		}

		// Kicked off before the folder merge — `workflows` holds only workflow rows
		// here — and awaited last, so it overlaps the resolvable-credentials lookup.
		const publicationStatuses =
			includePublicationStatus && this.globalConfig.workflows.useWorkflowPublicationService
				? this.getListPublicationStatuses(workflows.map((w) => w.id))
				: null;

		if (includeFolders) {
			workflows = this.mergeProcessedWorkflows(workflowsAndFolders, workflows);
		}

		// Add hasResolvableCredentials if dynamic credentials feature is licensed
		if (this.licenseState.isDynamicCredentialsLicensed()) {
			workflows = await this.addResolvableCredentialsFlag(workflows);
		}

		if (publicationStatuses) {
			const statuses = await publicationStatuses;
			// Only attach when set: workflows with no trigger rows (and folder rows,
			// whose ids never match) keep the legacy card indicator.
			workflows = workflows.map((workflow) => {
				const publicationStatus = statuses.get(workflow.id);
				return publicationStatus ? { ...workflow, publicationStatus } : workflow;
			});
		}

		return {
			workflows,
			count,
			...(executionBlockedCounts && { executionBlockedCounts }),
		};
	}

	/**
	 * List the workflows that `parentWorkflowId` can call as sub-workflows, for
	 * the sub-workflow picker. The caller must check that the user can update
	 * the parent workflow. Each row holds only the fields the picker shows.
	 */
	async getCallableSubworkflows(
		user: User,
		parentWorkflowId: string,
		{ query, skip, take }: ListCallableSubworkflowsQueryDto,
	): Promise<CallableSubworkflowsResponse> {
		const requiredScopes: Scope[] = ['workflow:read'];
		const [projectRoles, workflowRoles] = await Promise.all([
			this.roleService.rolesWithScope('project', requiredScopes),
			this.roleService.rolesWithScope('workflow', requiredScopes),
		]);

		const { workflows, count } = await this.workflowRepository.findCallableSubworkflows(
			user,
			{ scopes: requiredScopes, projectRoles, workflowRoles },
			parentWorkflowId,
			{ query, triggerNodeTypes: [EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE], skip, take },
		);

		const data = workflows.map((workflow) => {
			const project = workflow.shared?.[0]?.project;
			return {
				id: workflow.id,
				name: workflow.name,
				active: workflow.activeVersionId !== null,
				isArchived: workflow.isArchived,
				// Personal project names hold user names and emails, so only team names are returned.
				...(project?.type === 'team' ? { projectName: project.name } : {}),
			};
		});

		return { count, data };
	}

	private async resolveExecutionBlockedWorkflowIds(
		options?: ListQuery.Options,
	): Promise<ExecutionBlockedSelection | undefined> {
		const executionBlockedBy = options?.filter?.executionBlockedBy;
		if (!isStringArray(executionBlockedBy)) return undefined;

		const causes = parseExecutionBlockCauses(executionBlockedBy);
		if (causes.length === 0) return undefined;

		const queries =
			await this.executionBlockedWorkflowsProvider.findExecutionBlockedWorkflowIds(causes);
		return { causes, queries };
	}

	/**
	 * Counts the listed workflows that each selected cause matches, with all the other filters of
	 * the list. The callout of the list then names only the causes that the list contains.
	 */
	private async countEachExecutionBlockCause(
		user: User,
		sharingOptions: WorkflowSharingOptions,
		options: ListQuery.Options | undefined,
		{ causes, queries }: ExecutionBlockedSelection,
	): Promise<WorkflowExecutionBlockCounts> {
		const counts = await Promise.all(
			causes.map(async (cause) => {
				const workflowIdsIn = queries.byCause[cause];
				if (!workflowIdsIn) return 0;

				return await this.workflowRepository.countWithSharingSubquery(user, sharingOptions, {
					...options,
					workflowIdsIn,
				});
			}),
		);

		return Object.fromEntries(causes.map((cause, i) => [cause, counts[i]]));
	}

	/**
	 * The badge is decorative, so a failure of the aggregate must degrade to an
	 * unbadged list instead of failing the whole request.
	 */
	private async getListPublicationStatuses(
		workflowIds: string[],
	): Promise<Map<string, WorkflowListPublicationStatus>> {
		try {
			return await this.workflowPublicationStatusService.getListStatusesByWorkflowIds(workflowIds);
		} catch (error) {
			this.logger.warn('Failed to resolve publication statuses for the workflow list', {
				error: ensureError(error),
			});
			return new Map();
		}
	}

	private async addResolvableCredentialsFlag<
		T extends ListQueryDb.Workflow.Plain | ListQueryDb.Workflow.WithSharing,
	>(workflows: T[]): Promise<Array<T & { hasResolvableCredentials: boolean }>> {
		// Use lazy import to avoid circular dependency
		const { EnterpriseWorkflowService } = await import('./workflow.service.ee.js');
		const enterpriseWorkflowService = Container.get(EnterpriseWorkflowService);

		const workflowIds = workflows.map((w) => w.id);
		const workflowIdsWithResolvable =
			await enterpriseWorkflowService.getWorkflowIdsWithResolvableCredentials(workflowIds);

		return workflows.map((workflow) => ({
			...workflow,
			hasResolvableCredentials: workflowIdsWithResolvable.has(workflow.id),
		}));
	}

	private async processSharedWorkflows(
		workflows: ListQueryDb.Workflow.WithSharing[],
		options?: ListQuery.Options,
	) {
		const projectId = options?.filter?.projectId;

		const shouldAddProjectRelations = typeof projectId === 'string' && projectId !== '';

		if (shouldAddProjectRelations) {
			await this.addSharedRelation(workflows);
		}

		return workflows.map((workflow) => this.ownershipService.addOwnedByAndSharedWith(workflow));
	}

	private async addSharedRelation(workflows: ListQueryDb.Workflow.WithSharing[]): Promise<void> {
		const workflowIds = workflows.map((workflow) => workflow.id);
		const relations = await this.sharedWorkflowRepository.getAllRelationsForWorkflows(workflowIds);

		workflows.forEach((workflow) => {
			workflow.shared = relations.filter((relation) => relation.workflowId === workflow.id);
		});
	}

	private async addUserScopes(
		workflows: ListQueryDb.Workflow.Plain[] | ListQueryDb.Workflow.WithSharing[],
		user: User,
	) {
		const projectRelations = await this.projectService.getProjectRelationsForUser(user);

		return workflows.map((workflow) =>
			this.roleService.addScopes(workflow, user, projectRelations),
		);
	}

	private isWorkflowWithSharing(
		workflow: ListQueryDb.Workflow.Plain,
	): workflow is ListQueryDb.Workflow.WithSharing {
		return 'shared' in workflow;
	}

	private cleanupSharedField(
		workflows: ListQueryDb.Workflow.Plain[] | ListQueryDb.Workflow.WithSharing[],
	): void {
		/*
			This is to emulate the old behavior of removing the shared field as
			part of `addOwnedByAndSharedWith`. We need this field in `addScopes`
			though. So to avoid leaking the information we just delete it.
		*/
		workflows.forEach((workflow) => {
			if (this.isWorkflowWithSharing(workflow)) {
				delete workflow.shared;
			}
		});
	}

	private mergeProcessedWorkflows(
		workflowsAndFolders: WorkflowFolderUnionFull[],
		processedWorkflows: ListQueryDb.Workflow.Plain[] | ListQueryDb.Workflow.WithSharing[],
	) {
		const workflowMap = new Map(processedWorkflows.map((workflow) => [workflow.id, workflow]));

		return workflowsAndFolders.map((item) =>
			item.resource === 'workflow' ? (workflowMap.get(item.id) ?? item) : item,
		);
	}

	/**
	 * Updates the workflow content (such as name, nodes, connections, settings, etc.).
	 *
	 * This method never updates the workflow's active fields (active, activeVersionId) directly.
	 * However, if settings change and the workflow has an active version, the workflow will be
	 * automatically reactivated to ensure the ActiveWorkflowManager uses the updated settings.
	 * For explicit activation or deactivation, use the activate/deactivate methods.
	 */

	async update(
		user: User,
		workflowUpdateData: WorkflowEntity,
		workflowId: string,
		options: WorkflowUpdateOptions = {},
		ctx: OperationContext = {},
	): Promise<WorkflowEntity> {
		const prepared = await this.prepareUpdate(user, workflowUpdateData, workflowId, options, ctx);
		const saved = options.customFields
			? await this.workflowRepository.runInTransaction(
					ctx,
					async (_trx, trxCtx) => await this.savePreparedUpdate(prepared, trxCtx),
				)
			: await this.savePreparedUpdate(prepared);
		return await this.finishUpdate(prepared, saved);
	}

	private hasUpdateHooks() {
		return (
			this.externalHooks.hasHook('workflow.update') ||
			this.externalHooks.hasHook('workflow.afterUpdate')
		);
	}

	/** Save consecutive updates to workflows that belong to one import target. */
	async updateWorkflowsFromImport(
		user: User,
		projectId: string,
		entries: {
			workflowId: string;
			update: WorkflowEntity;
			tagIds?: string[];
			allowArchivedUpdate: boolean;
		}[],
		publicApi: PublicApiCaller,
		ctx: OperationContext = {},
	) {
		assertWorkflowImportRoot(ctx);
		const options = (entry: (typeof entries)[number]): WorkflowUpdateOptions => ({
			publicApi,
			source: 'import',
			allowUnresolvedErrorWorkflow: true,
			allowArchivedUpdate: entry.allowArchivedUpdate,
			tagIds: entry.tagIds,
		});
		const updateIndividually = async (items: typeof entries) => {
			const results: WorkflowEntity[] = [];
			for (const entry of items) {
				entry.update.nodes = structuredClone(entry.update.nodes);
				entry.update.connections = structuredClone(entry.update.connections);
				results.push(await this.update(user, entry.update, entry.workflowId, options(entry), ctx));
			}
			return results;
		};
		// An update hook can change the next workflow or read the result of the previous update.
		if (this.hasUpdateHooks()) return await updateIndividually(entries);

		const ids = entries.map(({ workflowId }) => workflowId);
		const stored = await this.workflowFinderService.findWorkflowsByIdsForUser(
			ids,
			user,
			['workflow:update'],
			{ includeShares: true, includeActiveVersion: true },
		);
		const byId = new Map(stored.map((w) => [w.id, w]));
		const updates = entries.map(({ workflowId, update }) => {
			const workflow = byId.get(workflowId);
			if (!workflow?.shared.some((s) => s.role === 'workflow:owner' && s.projectId === projectId)) {
				throw new NotFoundError(
					'You do not have permission to update this workflow. Ask the owner to share it with you.',
				);
			}
			return { stored: workflow, update };
		});
		const credentials = await WorkflowHelpers.cacheImportCredentialNames(
			entries.map(({ update }) => update),
		);
		let tampering: WorkflowTamperingBatch | undefined;
		if (this.licenseState.isSharingLicensed()) {
			const { EnterpriseWorkflowService } = await import('./workflow.service.ee.js');
			tampering = await Container.get(EnterpriseWorkflowService).prepareTamperingBatch(
				user,
				projectId,
				updates,
			);
		}
		const prepared: PreparedWorkflowUpdate[] = [];
		for (const [i, { stored: previous, update }] of updates.entries()) {
			// A hook can register while the import reads or prepares workflows.
			if (this.hasUpdateHooks()) break;
			const item = await this.prepareUpdateInternal(
				user,
				update,
				previous.id,
				options(entries[i]),
				ctx,
				{
					previous,
					projectId,
					credentials,
					tampering,
				},
			);
			prepared.push(item);
			// A shared workflow uses its own credential grants. The final project check
			// cannot recheck them, so save it before preparing another workflow.
			if (tampering && previous.shared.length > 1) break;
			// Reactivation must succeed before the next save. After this commit, check
			// access and credentials again for each remaining workflow.
			if (item.settingsChanged && previous.activeVersionId) break;
		}
		await WorkflowHelpers.assertImportCredentialNamesCurrent(
			prepared.map(({ workflow }) => workflow),
			credentials,
		);
		const saved = prepared.length
			? await this.saveImportUpdates(user, projectId, prepared, ctx, tampering)
			: [];
		return saved.concat(await updateIndividually(entries.slice(prepared.length)));
	}

	private async saveImportUpdates(
		user: User,
		projectId: string,
		prepared: PreparedWorkflowUpdate[],
		ctx: OperationContext,
		tampering?: WorkflowTamperingBatch,
	) {
		// The shares are only for authorization. The saved event has tags and the active version.
		const workflows = prepared.map(({ workflow, previousWorkflow }) => {
			Reflect.deleteProperty(workflow, 'shared');
			Reflect.deleteProperty(previousWorkflow, 'activeVersion');
			return workflow;
		});
		await tampering?.assertCurrentAccess(workflows);
		const draftIndexed = await this.txRunner.run(ctx, async (trxCtx) => {
			await this.workflowRepository.updateManyFromImport(
				prepared.map(({ previousWorkflow, workflow, cleared, options: { tagIds } }) => ({
					previousWorkflow,
					workflow,
					cleared,
					tagIds,
				})),
				projectId,
				await this.workflowFinderService.workflowAccessRoles(user, ['workflow:update'], trxCtx),
				trxCtx,
			);
			const versions = prepared.filter((p) => p.saveNewVersion).map((p) => p.workflow);
			if (versions.length)
				await this.workflowHistoryService.saveImportedVersions(user, versions, 'import', trxCtx);
			return await this.workflowIndexService.indexUpdatedWorkflows(workflows, trxCtx);
		});
		for (const item of prepared) await this.finishUpdate(item, item.workflow, draftIndexed);
		return workflows;
	}

	/** Prepare before opening a transaction. Only save the returned data through savePreparedUpdate. */
	async prepareUpdate(
		user: User,
		workflowUpdateData: WorkflowEntity,
		workflowId: string,
		options: WorkflowUpdateOptions = {},
		ctx: OperationContext = {},
	): Promise<PreparedWorkflowUpdate> {
		return await this.prepareUpdateInternal(user, workflowUpdateData, workflowId, options, ctx);
	}

	private async prepareUpdateInternal(
		user: User,
		workflowUpdateData: WorkflowEntity,
		workflowId: string,
		options: WorkflowUpdateOptions,
		ctx: OperationContext,
		batch?: {
			previous: WorkflowEntity;
			projectId: string;
			credentials: WorkflowHelpers.ReplaceInvalidCredentialsCache;
			tampering?: WorkflowTamperingBatch;
		},
	): Promise<PreparedWorkflowUpdate> {
		const {
			expectedChecksum,
			tagIds,
			parentFolderId,
			forceSave = false,
			publicApi = false,
			publishIfActive = false,
			apiKeyScopes,
			aiBuilderAssisted = false,
			autosaved = false,
			source = 'ui',
			versionName,
			versionDescription,
			allowArchivedUpdate = false,
			allowUnresolvedErrorWorkflow = false,
			restoredFromVersionId,
			readOnlyNodeEdits = 'restore',
			unsentNodeFields = [],
			allowMissingCredentialIds,
			customFields,
		} = options;
		const workflow =
			batch?.previous ??
			(await this.workflowFinderService.findWorkflowForUser(workflowId, user, ['workflow:update']));

		if (!workflow) {
			this.logger.warn('User attempted to update a workflow without permissions', {
				workflowId,
				userId: user.id,
			});
			throw new NotFoundError(
				'You do not have permission to update this workflow. Ask the owner to share it with you.',
			);
		}

		if (workflow.isArchived && !allowArchivedUpdate) {
			throw new BadRequestError('Cannot update an archived workflow.');
		}

		await this.redactionEnforcementService.assertPolicyChangeAllowed(
			workflow.settings?.redactionPolicy,
			workflowUpdateData.settings?.redactionPolicy,
		);

		if (!allowUnresolvedErrorWorkflow) {
			await this.assertErrorWorkflowChangeAllowed(
				user,
				workflowId,
				workflow.settings,
				workflowUpdateData.settings,
			);
		}

		if (!forceSave && expectedChecksum) {
			await this._detectConflicts(workflow, expectedChecksum);
		}

		// check credentials for old format - scope to the workflow's owner project
		const ownerProjectId =
			batch?.projectId ?? (await this.ownershipService.getWorkflowProjectCached(workflowId)).id;
		const credentials =
			batch?.credentials ??
			(source === 'import' && !allowMissingCredentialIds?.size
				? await WorkflowHelpers.cacheImportCredentialNames([workflowUpdateData])
				: undefined);
		await WorkflowHelpers.replaceInvalidCredentials(
			workflowUpdateData,
			ownerProjectId,
			credentials,
			allowMissingCredentialIds,
		);

		// Central credential guard for every workflow write path. With sharing
		// enabled, reject new nodes that reference credentials the acting user
		// cannot access and revert edits to existing read-only credential nodes. A caller that
		// sets `readOnlyNodeEdits` to `reject` fails the save instead, because it cannot see the restore.
		// Runs after replaceInvalidCredentials so old-format/name references are
		// already resolved to IDs before the check.
		// Loaded lazily to avoid a circular import (workflow.service.ee pulls in
		// folder/project services which import this module).
		if (this.licenseState.isSharingLicensed()) {
			// A restore may bring back nodes whose credentials the user cannot use. Only a
			// version from this workflow's own history qualifies.
			let restoredNodes: INode[] | undefined;
			if (restoredFromVersionId) {
				const restoredVersion = await this.workflowHistoryService.findVersion(
					workflowId,
					restoredFromVersionId,
				);
				if (!restoredVersion) {
					throw new BadRequestError("The version to restore is not in this workflow's history.");
				}
				// Normalize the stored nodes the way the submitted ones were above, so a
				// credential renamed since that version still matches.
				const normalizedVersion = await WorkflowHelpers.replaceInvalidCredentials(
					{ ...workflowUpdateData, nodes: structuredClone(restoredVersion.nodes) },
					ownerProjectId,
				);
				restoredNodes = normalizedVersion.nodes;
			}

			const { EnterpriseWorkflowService } = await import('./workflow.service.ee.js');
			await Container.get(EnterpriseWorkflowService).preventTampering(
				workflowUpdateData,
				workflowId,
				user,
				restoredNodes,
				{ readOnlyNodeEdits, unsentNodeFields, allowMissingCredentialIds },
				...(batch?.tampering ? [batch.tampering] : []),
			);
		}

		await this.applyRestoredVersionSettings(workflow, workflowUpdateData, options);
		await this.prepareSettingsUpdate(user, workflow, workflowUpdateData, ownerProjectId);

		// A version-scoped change saves a new version. Only a live change republishes the active version.
		const settingsChange = compareWorkflowSettings(
			workflow.settings,
			workflowUpdateData.settings,
			this.WorkflowVersionedSettingsService.isEnabled(),
		);

		// Save a new version when nodes, connections, nodeGroups, or a version-scoped setting change
		const hasNodesKey = 'nodes' in workflowUpdateData;
		const hasConnectionsKey = 'connections' in workflowUpdateData;
		const hasNodeGroupsKey = 'nodeGroups' in workflowUpdateData;
		// History ignores key order. Only omit a database write when the JSON also has
		// the same order. Check one node at a time to bound the temporary strings.
		let reuseNodes = Boolean(batch);
		const nodesChanged =
			hasNodesKey &&
			(batch && Array.isArray(workflow.nodes)
				? workflowUpdateData.nodes.length !== workflow.nodes.length ||
					workflowUpdateData.nodes.some((node, i) => {
						const stored = workflow.nodes[i];
						if (JSON.stringify(node) === JSON.stringify(stored)) return false;
						reuseNodes = false;
						return !isEqual(node, stored);
					})
				: !isEqual(workflowUpdateData.nodes, workflow.nodes));
		const reuseConnections =
			batch &&
			JSON.stringify(workflowUpdateData.connections) === JSON.stringify(workflow.connections);
		const connectionsChanged =
			hasConnectionsKey &&
			!reuseConnections &&
			!isEqual(workflowUpdateData.connections, workflow.connections);
		const nodeGroupsChanged =
			hasNodeGroupsKey && !isEqual(workflowUpdateData.nodeGroups, workflow.nodeGroups);
		const structureChanged = nodesChanged || connectionsChanged || nodeGroupsChanged;
		const saveNewVersion = structureChanged || settingsChange.versioned;

		if (saveNewVersion) {
			workflowUpdateData.versionId = uuid();
			this.logger.debug(
				`Updating versionId for workflow ${workflowId} for user ${user.id} after saving`,
				{
					previousVersionId: workflow.versionId,
					newVersionId: workflowUpdateData.versionId,
				},
			);
		} else {
			// Do not let users change versionId directly
			workflowUpdateData.versionId = workflow.versionId;
		}

		if (structureChanged) {
			// A saved version needs nodes, connections, and node groups; backfill any the update
			// omitted from the persisted workflow so the history row records the effective state.
			workflowUpdateData.nodes = workflowUpdateData.nodes ?? workflow.nodes;
			workflowUpdateData.connections = workflowUpdateData.connections ?? workflow.connections;
			workflowUpdateData.nodeGroups = workflowUpdateData.nodeGroups ?? workflow.nodeGroups;
		}

		WorkflowHelpers.addNodeIds(workflowUpdateData);
		WorkflowHelpers.resolveNodeWebhookIds(workflowUpdateData, this.nodeTypes);
		// Validate structure and node groups only for structural changes; a metadata-only edit
		// re-persists an already-validated graph, so re-checking is redundant and could block on
		// legacy data. Both are safe to read off workflowUpdateData: it was backfilled above.
		if (structureChanged) {
			WorkflowHelpers.validateWorkflowStructure({
				nodes: workflowUpdateData.nodes,
				connections: workflowUpdateData.connections,
			});
			// Only a workflow with groups needs the flags.
			const rules = workflowUpdateData.nodeGroups?.length
				? await this.nodeGroupRulesFlagGate.getEnabledRules(user)
				: {};

			WorkflowHelpers.validateWorkflowNodeGroups(
				{
					nodes: workflowUpdateData.nodes,
					nodeGroups: workflowUpdateData.nodeGroups,
					connections: workflowUpdateData.connections,
				},
				WorkflowHelpers.makeGetNodeTypeForGrouping(this.nodeTypes),
				rules,
			);
		}

		if (hasNodesKey && nodesChanged) {
			this.deprecatedNodesValidationService.validateOnUpdate(
				workflowUpdateData.nodes,
				workflow.nodes,
				workflow.id,
			);
		}

		// Always set updatedAt to get millisecond precision
		workflowUpdateData.updatedAt = new Date();

		if (workflowUpdateData.name) {
			await validateEntity(workflowUpdateData);
		}

		// Validate pinData size after all mutations are applied
		if ('pinData' in workflowUpdateData) {
			WorkflowHelpers.validatePinDataSize({ ...workflow, ...workflowUpdateData });
		}

		// Reject illegal credential-to-node bindings before persisting
		const restrictionValidation = this.workflowValidationService.validateCredentialNodeRestrictions(
			workflowUpdateData.nodes ?? workflow.nodes,
		);
		if (!restrictionValidation.isValid) {
			throw new WorkflowValidationError(
				restrictionValidation.error ?? 'Credential binding is not allowed.',
			);
		}

		// A hook that registered during validation can change fields the batch does not write.
		// Stop before it runs. The next import will use individual updates.
		if (batch && this.externalHooks.hasHook('workflow.update')) {
			throw new ConflictError('A workflow update hook was registered. Try the import again.');
		}

		// Run external hook after all validation has passed, right before persisting
		await this.externalHooks.run('workflow.update', [
			workflowUpdateData,
			this.workflowHookContextService,
			toWorkflowLifecycleHookActor(user),
		]);

		// Gate the save on policy before persisting, so the author learns about a violation
		// while editing rather than at runtime. Carries the stored workflow alongside the
		// submitted one so a check can restrict its verdict to what this save adds.
		const cleared = await this.policyEnforcementService.enforceWorkflowSave(
			{
				workflow: {
					id: workflow.id,
					name: workflowUpdateData.name ?? workflow.name,
					nodes: workflowUpdateData.nodes ?? workflow.nodes,
				},
				storedWorkflow: { id: workflow.id, name: workflow.name, nodes: workflow.nodes },
				projectId: ownerProjectId,
			},
			{ kind: 'user', user },
		);

		const fieldsToUpdate = [
			'name',
			'nodes',
			'connections',
			'nodeGroups',
			'meta',
			'settings',
			'staticData',
			'pinData',
			'versionId',
			'description',
			'updatedAt',
			// do not update active fields
		];

		const updatePayload = pick(
			workflowUpdateData,
			fieldsToUpdate,
		) as QueryDeepPartialEntity<WorkflowEntity>;
		if (batch) {
			// The importer can leave an unchanged graph in place. Keep IDs added during preparation.
			if (
				reuseNodes &&
				!nodesChanged &&
				workflowUpdateData.nodes.every(
					(node, i) =>
						node.id === workflow.nodes[i].id && node.webhookId === workflow.nodes[i].webhookId,
				)
			)
				delete updatePayload.nodes;
			if (reuseConnections) delete updatePayload.connections;
			if (
				!nodeGroupsChanged &&
				JSON.stringify(workflowUpdateData.nodeGroups) === JSON.stringify(workflow.nodeGroups)
			)
				delete updatePayload.nodeGroups;
			// Match the ORM. A field without a value leaves the stored column intact.
			for (const key of Object.keys(updatePayload) as (keyof WorkflowEntity)[]) {
				if (updatePayload[key] === undefined) delete updatePayload[key];
			}
		} else if (
			!saveNewVersion &&
			!autosaved &&
			!publishIfActive &&
			updatePayload.nodes === undefined &&
			updatePayload.connections === undefined &&
			updatePayload.nodeGroups === undefined &&
			updatePayload.settings === undefined
		) {
			// A metadata edit can finish after another save. Keep the current draft version.
			delete updatePayload.versionId;
		}

		const versionIdToPublish =
			workflow.activeVersionId && publishIfActive ? workflowUpdateData.versionId : null;

		if (parentFolderId) {
			const project = await this.sharedWorkflowRepository.getWorkflowOwningProject(workflow.id);
			if (parentFolderId !== PROJECT_ROOT) {
				try {
					await this.folderRepository.findOneOrFailFolderInProject(
						parentFolderId,
						project?.id ?? '',
						'workflow',
					);
				} catch (e) {
					throw new FolderNotFoundError(parentFolderId);
				}
			}
			updatePayload.parentFolder = parentFolderId === PROJECT_ROOT ? null : { id: parentFolderId };
		}
		return {
			user,
			previousWorkflow: workflow,
			workflow: Object.assign(new WorkflowEntity(), workflow, updatePayload),
			changes: workflowUpdateData,
			updatePayload,
			cleared,
			saveNewVersion,
			versionIdToPublish,
			settingsChanged: settingsChange.live,
			ctx,
			options: {
				tagIds,
				autosaved,
				source,
				publicApi,
				apiKeyScopes,
				aiBuilderAssisted,
				versionName,
				versionDescription,
				customFields,
			},
		};
	}

	/**
	 * Strips the redaction changes that the license or the user's scopes do not allow.
	 * Then merges the partial settings into the stored settings.
	 */
	private async prepareSettingsUpdate(
		user: User,
		workflow: WorkflowEntity,
		workflowUpdateData: WorkflowEntity,
		projectId: string,
	) {
		// Strip redactionPolicy if instance lacks data-redaction license
		if (
			workflowUpdateData.settings?.redactionPolicy !== undefined &&
			workflowUpdateData.settings.redactionPolicy !== workflow.settings?.redactionPolicy &&
			!this.licenseState.isDataRedactionLicensed()
		) {
			delete workflowUpdateData.settings.redactionPolicy;
		}

		// Strip redactionPolicy if user lacks the required directional scope
		if (
			workflowUpdateData.settings?.redactionPolicy !== undefined &&
			workflowUpdateData.settings.redactionPolicy !== workflow.settings?.redactionPolicy
		) {
			const requiredScopes = getRequiredRedactionScopes(
				workflow.settings?.redactionPolicy,
				workflowUpdateData.settings.redactionPolicy,
			);

			const canUpdate = await userHasScopes(user, requiredScopes, false, {
				projectId,
			});
			if (!canUpdate) {
				delete workflowUpdateData.settings.redactionPolicy;
			}
		}

		// redactCallerExecutions is on when it is not set. Turning it off lowers redaction and
		// turning it on raises it, so strip a change the license or the user's scopes do not allow.
		if (workflowUpdateData.settings?.redactCallerExecutions !== undefined) {
			// The settings schema does not check this value. Any value other than `false` keeps the
			// setting on, so store a boolean and select the scope from it.
			const value: unknown = workflowUpdateData.settings.redactCallerExecutions;
			const turnsOn = value !== false;
			workflowUpdateData.settings.redactCallerExecutions = turnsOn;
			const wasOn = workflow.settings?.redactCallerExecutions !== false;
			const canUpdate =
				turnsOn === wasOn ||
				(this.licenseState.isDataRedactionLicensed() &&
					(await userHasScopes(
						user,
						[turnsOn ? 'workflow:enableRedaction' : 'workflow:disableRedaction'],
						false,
						{ projectId },
					)));
			if (!canUpdate) {
				delete workflowUpdateData.settings.redactCallerExecutions;
			}
		}

		// Merge settings to support partial updates
		if (workflowUpdateData.settings && workflow.settings) {
			workflowUpdateData.settings = {
				...workflow.settings,
				...workflowUpdateData.settings,
			};
		}

		if (workflowUpdateData.settings) {
			workflowUpdateData.settings = WorkflowHelpers.removeDefaultValues(
				workflowUpdateData.settings,
				this.globalConfig.executions.timeout,
			);
		}
	}

	/** A restore also brings back the version-scoped settings of the version, such as its engine. */
	private async applyRestoredVersionSettings(
		workflow: WorkflowEntity,
		workflowUpdateData: WorkflowEntity,
		{ restoredFromVersionId, restoredVersionSettings }: WorkflowUpdateOptions,
	) {
		if (!this.WorkflowVersionedSettingsService.isEnabled()) return;

		const storedSettings =
			restoredVersionSettings ??
			(restoredFromVersionId
				? await this.workflowHistoryService.findVersionSettings(workflow.id, restoredFromVersionId)
				: undefined);
		if (!storedSettings) return;

		// A version saved before history stored settings has no engine, so it restores v1.
		const versionSettings = pickVersionedSettings(storedSettings);

		// Leave the settings unset when the restore keeps the current values.
		const restored = applyVersionedSettings(workflow.settings, versionSettings);
		if (versionedSettingsEqual(workflow.settings, restored)) return;

		workflowUpdateData.settings = applyVersionedSettings(
			workflowUpdateData.settings,
			versionSettings,
		);
	}

	/** Pass the caller's context to include the workflow and history in its transaction. */
	async savePreparedUpdate(
		prepared: PreparedWorkflowUpdate,
		ctx: OperationContext = {},
		{ propagateVersionHistoryErrors = false }: { propagateVersionHistoryErrors?: boolean } = {},
	) {
		const { user, updatePayload, cleared, saveNewVersion } = prepared;
		const workflowId = prepared.workflow.id;
		const { tagIds, autosaved, source, versionName, versionDescription, customFields } =
			prepared.options;
		if (saveNewVersion) {
			const versionMetadata =
				versionName || versionDescription
					? { name: versionName, description: versionDescription }
					: undefined;
			// The saved workflow, so a version-scoped settings change also stores the unchanged nodes.
			await this.workflowHistoryService.saveVersion(
				user,
				prepared.workflow,
				workflowId,
				autosaved,
				source,
				undefined,
				versionMetadata,
				{ ctx, propagateErrors: propagateVersionHistoryErrors },
			);
		}
		await this.workflowRepository.updateContent(workflowId, updatePayload, {
			...ctx,
			policyCleared: cleared,
		});
		if (tagIds) {
			await this.workflowTagMappingRepository.overwriteTaggings(workflowId, tagIds, ctx);
		}
		if (customFields) {
			await this.customFieldValues.write('workflow', workflowId, customFields, ctx);
		}
		const savedWorkflow = await this.workflowRepository.get(
			{ id: workflowId },
			{ relations: ['tags', 'activeVersion'] },
			ctx,
		);
		if (!savedWorkflow) {
			throw new BadRequestError(
				`Workflow with ID "${workflowId}" could not be found to be updated.`,
			);
		}
		return savedWorkflow;
	}

	/** Run once after the save transaction commits. */
	async finishUpdate(
		prepared: PreparedWorkflowUpdate,
		updatedWorkflow: WorkflowEntity,
		draftIndexed?: boolean,
	) {
		const { user, previousWorkflow: workflow, versionIdToPublish, settingsChanged, ctx } = prepared;
		const workflowId = workflow.id;
		const { tagIds, source, publicApi, apiKeyScopes, aiBuilderAssisted } = prepared.options;

		if (updatedWorkflow.tags?.length && tagIds?.length) {
			updatedWorkflow.tags = this.tagService.sortByRequestOrder(updatedWorkflow.tags, {
				requestOrder: tagIds,
			});
		}
		await this.externalHooks.run('workflow.afterUpdate', [
			updatedWorkflow,
			this.workflowHookContextService,
			toWorkflowLifecycleHookActor(user),
		]);

		const settingsChangesDetail = this.calculateSettingsChanges(
			workflow.settings,
			updatedWorkflow.settings,
		);

		this.eventService.emit('workflow-saved', {
			user,
			workflow: updatedWorkflow,
			...(draftIndexed ? { draftIndexed } : {}),
			publicApi,
			previousWorkflow: workflow,
			aiBuilderAssisted,
			...(settingsChangesDetail && { settingsChanged: settingsChangesDetail }),
			source,
			...loginOf(ctx),
		});

		if (versionIdToPublish) {
			// Putting a different version live is a publication, so it has to clear the same bars as an
			// explicit publish. A caller who may write but not publish keeps the draft they just saved,
			// and the refusal names it. Re-applying the version that is already live publishes nothing
			// new, so it stays a plain update.
			if (versionIdToPublish !== workflow.activeVersionId) {
				await this.assertMayPublishOnSave(user, workflowId, apiKeyScopes, versionIdToPublish);
			}

			const publishedWorkflow = await this.activateWorkflow(
				user,
				workflowId,
				{
					versionId: versionIdToPublish,
					source,
					publicApi,
				},
				ctx,
			);
			// oxlint-disable-next-line typescript/no-deprecated
			updatedWorkflow.active = publishedWorkflow.active;
			updatedWorkflow.activeVersionId = publishedWorkflow.activeVersionId;
			updatedWorkflow.activeVersion = publishedWorkflow.activeVersion;
		} else if (settingsChanged && workflow.activeVersionId) {
			await this.activateWorkflow(
				user,
				workflowId,
				{
					versionId: workflow.activeVersionId,
					source,
					publicApi,
					publishHistory: 'none',
				},
				ctx,
			);
		}
		return updatedWorkflow;
	}

	/**
	 * Both bars a save-triggered publication has to clear: the API key's own publish scope (a key can
	 * be scoped more narrowly than its owner) and the caller's publish permission on the project.
	 * Refused rather than rolled back: the draft the caller was allowed to write stays saved, and the
	 * error carries its version so the caller does not have to read it back.
	 */
	private async assertMayPublishOnSave(
		user: User,
		workflowId: string,
		apiKeyScopes: readonly string[] | undefined,
		savedVersionId: string,
	): Promise<void> {
		if (apiKeyScopes && !apiKeyScopes.includes(PUBLISH_API_KEY_SCOPE)) {
			throw new WorkflowPublishForbiddenError({
				reason: 'insufficient_api_key_scope',
				versionId: savedVersionId,
			});
		}

		// Scoped to the workflow rather than its project, so a role granted by sharing the workflow
		// counts the same way it does on the publish endpoint.
		const canPublish = await userHasScopes(user, ['workflow:publish'], false, { workflowId });

		if (!canPublish) {
			this.logger.warn('User saved a draft but may not publish it', {
				workflowId,
				userId: user.id,
			});
			throw new WorkflowPublishForbiddenError({
				reason: 'insufficient_permissions',
				versionId: savedVersionId,
			});
		}
	}

	private async _addToActiveWorkflowManager(
		user: User,
		workflowId: string,
		workflow: WorkflowEntity,
		mode: 'activate' | 'update',
		options: {
			source: WorkflowActionSource;
			publicApi?: PublicApiCaller;
			previousActiveVersionId?: string | null;
		} = { source: 'ui' },
		ctx: OperationContext = {},
	): Promise<void> {
		let didPublish = false;
		try {
			await this.activeWorkflowManager.add(workflowId, mode, undefined, {
				actor: { kind: 'user', user },
				// The publish record for this user is written only after `add` succeeds.
				publisherId: user.id,
			});
			didPublish = true;
		} catch (error) {
			// Activation failed partway through. It may already have registered triggers
			// e.g. a Schedule Trigger before throwing; this ensures they get deregistered,
			// which otherwise may cause them to start unintended executions.
			// Done before the rollback below so the active version is still
			// resolvable by `clearWebhooks`. A credential refusal registers nothing,
			// and the teardown would call the trigger nodes with the refused credentials.
			if (!(error instanceof TriggerCredentialAccessError)) {
				try {
					await this.activeWorkflowManager.remove(workflowId);

					this.logger.warn(
						`Rolled back partial activation of workflow "${workflowId}"; triggers deregistered`,
						{ workflowId },
					);
				} catch (cleanupError) {
					this.logger.error(`Failed to roll back partial activation of workflow "${workflowId}"`, {
						workflowId,
						error: cleanupError,
					});
				}
			}

			const rollbackPayload = {
				active: false,
				activeVersionId: null,
				activeVersion: null,
			};
			await this.workflowRepository.update(workflowId, rollbackPayload);

			// Also set it in the returned data
			// oxlint-disable-next-line typescript/no-deprecated
			workflow.active = rollbackPayload.active;
			workflow.activeVersionId = rollbackPayload.activeVersionId;
			workflow.activeVersion = rollbackPayload.activeVersion;

			const message = (error as Error).message;
			const description = getErrorDescription(error);

			throw new WorkflowActivationBadRequestError(message, {
				nodeId: getErrorNodeId(error),
				description,
			});
		} finally {
			if (didPublish) {
				assert(workflow.activeVersionId !== null);

				await this.workflowPublishHistoryRepository.addRecord({
					workflowId,
					versionId: workflow.activeVersionId,
					event: 'activated',
					userId: user.id,
				});

				await this._indexPublishedVersion(
					workflow,
					workflow.activeVersionId,
					workflow.activeVersion?.nodes ?? workflow.nodes,
				);

				this.eventService.emit('workflow-activated', {
					user,
					workflowId,
					workflow,
					previousActiveVersionId: options.previousActiveVersionId ?? undefined,
					publicApi: options.publicApi ?? false,
					source: options.source,
					...loginOf(ctx),
				});
			}
		}
	}

	private async _findConflictingWebhooks(
		workflowEntity: WorkflowEntity,
		versionToActivate: WorkflowHistory,
	) {
		const workflow = new Workflow({
			id: workflowEntity.id,
			nodes: versionToActivate.nodes,
			connections: versionToActivate.connections,
			active: !!workflowEntity.activeVersion,
			settings: workflowEntity.settings,
			nodeTypes: this.nodeTypes,
		});
		const additionalData = await getWorkflowExecutionData({
			workflowId: workflow.id,
		});

		await workflow.expression.acquireIsolate();
		try {
			return await this.webhookService.findWebhookConflicts(workflow, additionalData);
		} finally {
			await workflow.expression.releaseIsolate();
		}
	}

	private async _detectWebhookConflicts(
		workflowEntity: WorkflowEntity,
		versionToActivate: WorkflowHistory,
	) {
		const conflicts = await this._findConflictingWebhooks(workflowEntity, versionToActivate);

		if (conflicts.length > 0) {
			throw new ConflictError(
				WEBHOOK_CONFLICT_MESSAGE,
				JSON.stringify(
					conflicts.map(({ trigger, conflict }) => ({
						trigger,
						conflict,
					})),
				),
			);
		}
	}

	/**
	 * Activates a workflow by setting its activeVersionId and adding it to the active workflow manager.
	 * @param user - The user activating the workflow
	 * @param workflowId - The ID of the workflow to activate
	 * @param options - Optional versionId, name and description updates
	 * @returns The activated workflow
	 */
	async activateWorkflow(
		user: User,
		workflowId: string,
		options?: ActivateWorkflowOptions,
		ctx: OperationContext = {},
	): Promise<WorkflowEntity> {
		return await this._activateWorkflow(
			user,
			workflowId,
			{ ...options, fromSourceControlPull: false },
			ctx,
		);
	}

	/**
	 * Publishes a version that a source control pull imported. A publish guard can relax its
	 * checks for it.
	 * `SourceControlImportService` is the single caller.
	 */
	async activateWorkflowFromSourceControlPull(
		user: User,
		workflowId: string,
		versionId: string,
	): Promise<WorkflowEntity> {
		return await this._activateWorkflow(user, workflowId, {
			versionId,
			fromSourceControlPull: true,
		});
	}

	/**
	 * Republish independent package updates. An absent result tells the caller to publish
	 * individually, with the usual access checks and hook order.
	 */
	async republishFromImport(
		user: User,
		drafts: WorkflowEntity[],
		projectId: string,
		publicApi: PublicApiCaller,
		ctx: OperationContext = {},
	): Promise<Map<string, ImportPublicationResult> | undefined> {
		assertWorkflowImportRoot(ctx);
		if (
			!this.globalConfig.workflows.useWorkflowPublicationService ||
			this.externalHooks.hasHook('workflow.activate')
		)
			return;

		const ids = drafts.map((draft) => draft.id);
		const stored = await this.workflowFinderService.findWorkflowsByIdsForUser(
			ids,
			user,
			['workflow:publish'],
			{ includeShares: true },
		);
		const results = new Map<string, ImportPublicationResult>();
		const conflict = new ConflictError(
			'A workflow changed during publication. Try the import again.',
		);
		const byId = new Map(stored.map((w) => [w.id, w]));
		const project = stored
			.flatMap((w) => w.shared)
			.find((share) => share.role === 'workflow:owner' && share.projectId === projectId)?.project;
		const versions = await this.workflowHistoryService.getVersionsForPublish(user, stored);
		const candidates = [];
		for (const draft of drafts) {
			const workflow = byId.get(draft.id);
			if (!workflow) {
				const error = new NotFoundError(
					'You do not have permission to activate this workflow. Ask the owner to share it with you.',
				);
				results.set(draft.id, { workflow: draft, error });
				continue;
			}
			const version = versions.get(draft.id);
			if (
				!project ||
				workflow.isArchived ||
				!workflow.shared.some((s) => s.role === 'workflow:owner' && s.projectId === projectId) ||
				!version ||
				!workflow.activeVersionId ||
				workflow.activeVersionId === version.versionId ||
				version.versionId !== draft.versionId ||
				draft.activeVersionId !== workflow.activeVersionId
			) {
				results.set(draft.id, { workflow, error: conflict });
				continue;
			}
			candidates.push({ workflow, version, previousActiveVersionId: workflow.activeVersionId });
		}
		if (!project || !candidates.length) return results;
		const prepared: {
			workflow: WorkflowEntity;
			activated: WorkflowEntity;
			nodes: INode[];
			previousActiveVersionId: string;
		}[] = [];
		for (const { workflow, version, previousActiveVersionId } of candidates) {
			try {
				const nodes = await this.preparePublication(
					user,
					workflow,
					version,
					version.versionId,
					false,
				);
				const activated = this.activatedWorkflow(workflow, version, version.versionId);
				prepared.push({ workflow, activated, nodes, previousActiveVersionId });
			} catch (error) {
				results.set(workflow.id, { workflow, error: ensureError(error) });
			}
		}
		if (!prepared.length) return results;
		// A credential can change during review. Check the current grants and identity
		// requirements before committing any of the approved versions.
		const accepted: typeof prepared = [];
		for (const item of prepared) {
			const { workflow, nodes } = item;
			try {
				await this._validateDynamicCredentials(workflow.id, nodes, workflow.settings);
				await this._validatePublisherCredentialAccess(workflow.id, user, nodes);
				accepted.push(item);
			} catch (error) {
				results.set(workflow.id, { workflow, error: ensureError(error) });
			}
		}
		if (!accepted.length) return results;

		let publication;
		try {
			publication = await this.txRunner.run(ctx, async (trxCtx) => {
				const conflicts = await this.workflowRepository.republishImportedDrafts(
					accepted.map((item) => item.workflow),
					project.id,
					await this.workflowFinderService.workflowAccessRoles(user, ['workflow:publish'], trxCtx),
					trxCtx,
				);
				const committed = accepted.filter(({ workflow }) => !conflicts.has(workflow.id));
				if (!committed.length) return { conflicts, committed, indexed: false };
				const requests = committed.map(({ workflow, previousActiveVersionId }) => ({
					workflowId: workflow.id,
					publishedVersionId: workflow.versionId,
					previousActiveVersionId,
				}));
				await this.workflowPublishHistoryRepository.recordRepublications(user.id, requests, trxCtx);
				await this.outboxRepository.enqueuePublications(requests, trxCtx);
				const indexed = await this.workflowIndexService.indexPublishedWorkflows(
					committed.map(({ activated, nodes }) => ({ ...activated, nodes })),
					trxCtx,
				);
				return { conflicts, committed, indexed };
			});
		} catch (error) {
			const failure = ensureError(error);
			for (const { workflow } of accepted) results.set(workflow.id, { workflow, error: failure });
			return results;
		}
		const { conflicts, committed, indexed } = publication;
		if (committed.length) this.workflowPublicationNotifier.requestDrain();
		if (conflicts.size) {
			// A concurrent unpublish can change the active version in the import summary.
			try {
				const current = await this.workflowFinderService.findWorkflowsByIdsForUser(
					[...conflicts],
					user,
					['workflow:read'],
				);
				for (const workflow of current) byId.set(workflow.id, workflow);
			} catch (error) {
				this.logger.warn('Could not refresh the import summary.', {
					error: ensureError(error).message,
				});
			}
			for (const id of conflicts) results.set(id, { workflow: byId.get(id)!, error: conflict });
		}
		for (const { workflow, activated, nodes } of committed) {
			try {
				await this.finishOutboxPublication(
					user,
					workflow,
					activated,
					nodes,
					'import',
					publicApi,
					ctx,
					indexed,
				);
				await this.workflowMutationHooks.afterWorkflowPublished({
					workflowId: workflow.id,
					versionId: workflow.versionId,
					userId: user.id,
				});
				results.set(workflow.id, { workflow: activated });
			} catch (error) {
				results.set(workflow.id, { workflow: activated, error: ensureError(error) });
			}
		}
		return results;
	}

	private activatedWorkflow(
		workflow: WorkflowEntity,
		versionToActivate: WorkflowHistory,
		activeVersionId: string,
	) {
		return this.workflowRepository.create({
			...workflow,
			// oxlint-disable-next-line typescript/no-deprecated -- Preserve the active field for existing event consumers.
			active: true,
			activeVersionId,
			activeVersion: versionToActivate,
			nodes: versionToActivate.nodes,
			connections: versionToActivate.connections,
		});
	}

	private async finishOutboxPublication(
		user: User,
		workflow: WorkflowEntity,
		activatedWorkflow: WorkflowEntity,
		nodesToPublish: INode[],
		source: WorkflowActionSource,
		publicApi: PublicApiCaller,
		ctx: OperationContext,
		indexed = false,
	) {
		const { id: workflowId, activeVersionId: previousActiveVersionId } = workflow;
		const login = loginOf(ctx);
		if (previousActiveVersionId) {
			this.eventService.emit('workflow-deactivated', {
				user,
				workflowId,
				workflow,
				publicApi,
				deactivatedVersionId: previousActiveVersionId,
				source,
				...login,
			});
		}

		// The hook can change `versionToActivate.nodes`; index the nodes that are registered.
		if (!indexed)
			await this._indexPublishedVersion(
				activatedWorkflow,
				activatedWorkflow.activeVersionId!,
				nodesToPublish,
			);

		this.eventService.emit('workflow-activated', {
			user,
			workflowId,
			workflow: activatedWorkflow,
			previousActiveVersionId: previousActiveVersionId ?? undefined,
			publicApi,
			source,
			...login,
		});
	}

	private async preparePublication(
		user: User,
		workflow: WorkflowEntity,
		versionToActivate: WorkflowHistory,
		versionIdToActivate: string,
		fromSourceControlPull: boolean,
	) {
		const { id: workflowId, activeVersionId: previousActiveVersionId } = workflow;
		await this._detectWebhookConflicts(workflow, versionToActivate);

		await this._validateNodes(workflowId, versionToActivate.nodes, versionToActivate.connections);
		await this._validateDynamicCredentials(workflowId, versionToActivate.nodes, workflow.settings);
		if (versionIdToActivate !== previousActiveVersionId) {
			await this._validatePublisherCredentialAccess(workflowId, user, versionToActivate.nodes);
		}
		await this._validateSubWorkflowReferences(workflowId, versionToActivate.nodes);
		if (this.globalConfig.workflows.useWorkflowPublicationService) {
			this._validateTriggerNodeIds(workflowId, versionToActivate);
		}

		// A hook can change the candidate in place. Keep the nodes that will actually run.
		const hasActivationHook = this.externalHooks.hasHook('workflow.activate');
		const nodesToPublish = hasActivationHook
			? structuredClone(versionToActivate.nodes)
			: versionToActivate.nodes;
		if (hasActivationHook) {
			const candidateWorkflow = this.activatedWorkflow(
				workflow,
				versionToActivate,
				versionIdToActivate,
			);
			try {
				await this.externalHooks.run('workflow.activate', [
					candidateWorkflow,
					this.workflowHookContextService,
					toWorkflowLifecycleHookActor(user),
				]);
			} catch (error) {
				throw new WorkflowActivationBadRequestError(ensureError(error).message, {
					nodeId: getErrorNodeId(error),
					description: getErrorDescription(error),
				});
			}
		}
		// Polices what gets registered — the version row, not the hook's candidate.
		// Enforced on a same-version republish too.
		await enforceWorkflowPublishPolicy(
			this.policyEnforcementService,
			this.ownershipService,
			{ id: workflowId, name: workflow.name, nodes: nodesToPublish },
			{ kind: 'user', user },
		);

		// re-applying the already-published version (e.g. a settings-only update)
		// publishes no new version, so the review gate must not block it.
		//
		// This check is deliberately not serialized with review mutations: putting
		// publishing behind the review feature's global lock would slow down a core
		// workflow operation for every instance. A review opened just after this
		// passes, or just before an approval's auto-publish reaches it, therefore
		// races — accepted, because both outcomes degrade gracefully (the approval
		// stands and auto-publish reports `failed`).`.
		if (versionIdToActivate !== previousActiveVersionId) {
			await this.workflowPublishGuard.assertCanPublish(workflowId, {
				versionId: versionIdToActivate,
				fromSourceControlPull,
			});
		}

		return nodesToPublish;
	}

	// eslint-disable-next-line complexity
	private async _activateWorkflow(
		user: User,
		workflowId: string,
		options: ActivateWorkflowOptions & { fromSourceControlPull: boolean },
		ctx: OperationContext = {},
	): Promise<WorkflowEntity> {
		const source = options.source ?? 'ui';
		const publicApi = options.publicApi ?? false;
		const login = loginOf(ctx);

		let workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:publish',
		]);

		// Re-applying the version that is already live publishes nothing new. It only re-registers the
		// triggers so a settings change takes effect, so an editor's own scopes are enough. Resolved as
		// a fallback, leaving the publish path above untouched. `workflow:read` joins the update scope
		// because this path reads the live version back out of history below.
		const resolvedWithEditorScopes = workflow === null;
		if (resolvedWithEditorScopes) {
			workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
				'workflow:read',
				'workflow:update',
			]);
		}

		if (!workflow) {
			this.logger.warn('User attempted to activate a workflow without permissions', {
				workflowId,
				userId: user.id,
			});
			throw new NotFoundError(
				'You do not have permission to activate this workflow. Ask the owner to share it with you.',
			);
		}

		if (workflow.isArchived) {
			throw new BadRequestError('Cannot activate an archived workflow.');
		}

		const versionIdToActivate = options.versionId ?? workflow.versionId;
		const previousActiveVersionId = workflow.activeVersionId;

		// Reached with access to the workflow but not the right to release a version, so there is no
		// existence to hide behind a 404 here.
		if (resolvedWithEditorScopes && versionIdToActivate !== previousActiveVersionId) {
			this.logger.warn('User attempted to publish a workflow without permissions', {
				workflowId,
				userId: user.id,
			});
			throw new ForbiddenError(
				'You do not have permission to publish this workflow. Ask the owner to publish it for you.',
			);
		}

		let versionToActivate: WorkflowHistory;
		try {
			versionToActivate = await this.workflowHistoryService.getVersion(
				user,
				workflow.id,
				versionIdToActivate,
				{
					publishHistory: 'none',
				},
			);
		} catch (error) {
			if (error instanceof WorkflowHistoryVersionNotFoundError) {
				throw new NotFoundError('Version not found');
			}
			throw error;
		}

		if (options.expectedChecksum) {
			await this._detectConflicts(workflow, options.expectedChecksum);
		}

		const nodesToPublish = await this.preparePublication(
			user,
			workflow,
			versionToActivate,
			versionIdToActivate,
			options.fromSourceControlPull,
		);

		if (this.globalConfig.workflows.useWorkflowPublicationService) {
			await this._publishViaOutbox(
				user.id,
				workflowId,
				versionIdToActivate,
				previousActiveVersionId,
				workflow.updatedAt,
			);

			const activated = this.activatedWorkflow(workflow, versionToActivate, versionIdToActivate);
			await this.finishOutboxPublication(
				user,
				workflow,
				activated,
				nodesToPublish,
				source,
				publicApi,
				ctx,
			);
		} else {
			if (previousActiveVersionId) {
				await this.activeWorkflowManager.remove(workflowId);

				this.eventService.emit('workflow-deactivated', {
					user,
					workflowId,
					workflow,
					publicApi,
					deactivatedVersionId: previousActiveVersionId,
					source,
					...login,
				});
				await this.workflowPublishHistoryRepository.addRecord({
					workflowId,
					versionId: previousActiveVersionId,
					event: 'deactivated',
					userId: user.id,
				});
			}

			const activationMode = previousActiveVersionId ? 'update' : 'activate';

			await this.workflowRepository.update(workflowId, {
				activeVersionId: versionIdToActivate,
				// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
				active: true,
				// workflow content did not change, so we keep updatedAt as is
				updatedAt: workflow.updatedAt,
			});

			const workflowForActivation = await this.workflowRepository.findOne({
				where: { id: workflowId },
				relations: ['activeVersion'],
			});

			if (!workflowForActivation) {
				throw new NotFoundError(`Workflow with ID "${workflowId}" could not be found.`);
			}

			await this._addToActiveWorkflowManager(
				user,
				workflowId,
				workflowForActivation,
				activationMode,
				{ source, publicApi, previousActiveVersionId },
				ctx,
			);
		}

		// The publication commit boundary: both branches above have durably published the
		// version (outbox record committed / triggers registered and history recorded). The
		// metadata update and re-fetch below can still fail, but the publication — and this
		// record of it — stand. The hook must not throw.
		await this.workflowMutationHooks.afterWorkflowPublished({
			workflowId,
			versionId: versionIdToActivate,
			userId: user.id,
		});

		if (options.name !== undefined || options.description !== undefined) {
			const updateFields: UpdateWorkflowHistoryVersionDto = {};
			if (options.name !== undefined) updateFields.name = options.name;
			if (options.description !== undefined) updateFields.description = options.description;
			await this.workflowHistoryService.updateVersion(workflowId, versionIdToActivate, {
				...updateFields,
				...(savesDisposableVersions(source) ? {} : { isDisposable: false }),
			});
		}

		// Fetch workflow again with workflowPublishHistory after activation to include the new entry
		const updatedWorkflow = await this.workflowRepository.findOne({
			where: { id: workflowId },
			relations: { activeVersion: true },
		});

		if (!updatedWorkflow) {
			throw new NotFoundError(`Workflow with ID "${workflowId}" could not be found.`);
		}

		const publishHistory = options.publishHistory ?? 'all';
		if (updatedWorkflow.activeVersion && publishHistory !== 'none') {
			updatedWorkflow.activeVersion.workflowPublishHistory =
				await this.workflowPublishHistoryRepository.findByVersion(
					workflowId,
					updatedWorkflow.activeVersion.versionId,
					publishHistory,
				);
		}

		return updatedWorkflow;
	}

	/**
	 * Deactivates a workflow by removing it from the active workflow manager and setting activeVersionId to null.
	 * @param user - The user deactivating the workflow
	 * @param workflowId - The ID of the workflow to deactivate
	 * @param options - Optional settings including expectedChecksum for conflict detection and the public API caller
	 * @returns The deactivated workflow
	 */
	async deactivateWorkflow(
		user: User,
		workflowId: string,
		options?: {
			expectedChecksum?: string;
			source?: WorkflowActionSource;
			publicApi?: PublicApiCaller;
		},
		ctx: OperationContext = {},
	): Promise<WorkflowEntity> {
		const source = options?.source ?? 'ui';
		const publicApi = options?.publicApi ?? false;
		const workflow = await this.workflowFinderService.findWorkflowForUser(
			workflowId,
			user,
			['workflow:unpublish'],
			{ includeActiveVersion: true, publishHistory: 'none' },
		);

		if (!workflow) {
			this.logger.warn('User attempted to deactivate a workflow without permissions', {
				workflowId,
				userId: user.id,
			});
			throw new NotFoundError(
				'You do not have permission to deactivate this workflow. Ask the owner to share it with you.',
			);
		}

		const deactivatedVersionId = workflow.activeVersionId;
		if (deactivatedVersionId === null) {
			return workflow;
		}

		if (options?.expectedChecksum) {
			await this._detectConflicts(workflow, options.expectedChecksum);
		}

		// `active` is still true here: the hook sees the pre-deactivation state so it can veto.
		const deactivatedWorkflow = this.workflowRepository.create({
			...workflow,
			versionId: deactivatedVersionId,
			activeVersion: null,
			nodes: workflow.activeVersion?.nodes ?? workflow.nodes,
			connections: workflow.activeVersion?.connections ?? workflow.connections,
		});

		try {
			await this.externalHooks.run('workflow.deactivate', [
				deactivatedWorkflow,
				this.workflowHookContextService,
				toWorkflowLifecycleHookActor(user),
			]);
		} catch (error) {
			throw new WorkflowDeactivationBadRequestError(ensureError(error).message, {
				description: getErrorDescription(error),
			});
		}

		await this._teardownActiveVersion(workflow, deactivatedVersionId, user.id);

		// Update the workflow object for response
		// oxlint-disable-next-line typescript/no-deprecated
		workflow.active = false;
		workflow.activeVersionId = null;
		workflow.activeVersion = null;

		this.eventService.emit('workflow-deactivated', {
			user,
			workflowId,
			workflow,
			publicApi,
			deactivatedVersionId,
			source,
			...loginOf(ctx),
		});

		return workflow;
	}

	/**
	 * Deactivates a workflow without a user context (system-initiated, e.g.
	 * crash-loop auto-deactivation). Skips permission and checksum checks and
	 * does not emit `workflow-deactivated`; publish history records a null user.
	 */
	async deactivateWorkflowAsSystem(
		workflowId: string,
		reason: SystemDeactivationReason,
	): Promise<void> {
		const workflow = await this.workflowRepository.findOne({
			where: { id: workflowId },
			relations: { activeVersion: true },
		});
		if (!workflow) return;

		const deactivatedVersionId = workflow.activeVersionId;
		if (deactivatedVersionId === null) return;

		await this._forceUnpublish(workflow, deactivatedVersionId, null);

		await this.workflowIndexService.removePublishedDependenciesForWorkflow(workflowId);

		this.eventService.emit('workflow-deactivated-by-system', {
			workflowId,
			workflowName: workflow.name,
			deactivatedVersionId,
			reason,
		});
	}

	/** Unpublishes in a way the `workflow.deactivate` hook cannot block: a hook failure is a warning. */
	private async _forceUnpublish(
		workflow: WorkflowEntity,
		deactivatedVersionId: string,
		user: User | null,
	): Promise<void> {
		// `active` is still true here: the hook sees the pre-deactivation state.
		const deactivatedWorkflow = this.workflowRepository.create({
			...workflow,
			versionId: deactivatedVersionId,
			activeVersion: null,
			nodes: workflow.activeVersion?.nodes ?? workflow.nodes,
			connections: workflow.activeVersion?.connections ?? workflow.connections,
		});

		try {
			await this.externalHooks.run(
				'workflow.deactivate',
				user
					? [
							deactivatedWorkflow,
							this.workflowHookContextService,
							toWorkflowLifecycleHookActor(user),
						]
					: [deactivatedWorkflow, this.workflowHookContextService],
			);
		} catch (error) {
			this.logger.warn('workflow.deactivate hook failed, proceeding with the unpublish', {
				workflowId: workflow.id,
				error: ensureError(error).message,
			});
		}

		await this._teardownActiveVersion(workflow, deactivatedVersionId, user?.id ?? null);
	}

	/**
	 * Publishes a new system-authored version of an already-active workflow,
	 * without a user: inserts the `workflow_history` row (author `'n8n'`),
	 * advances `activeVersionId`, records publish history with a null user, and
	 * enqueues the outbox record. The draft plane — `workflow_entity.nodes`,
	 * `versionId`, `updatedAt` — stays untouched.
	 *
	 * Publication-service plane only; the caller owns flag and leader concerns.
	 * Skips user-facing activation validation and lifecycle hooks: the workflow
	 * is already active, and the content comes from internal correction code,
	 * which may legitimately fail user-facing checks (e.g. duplicate node
	 * names).
	 *
	 * The write only lands if the active version is still
	 * `expectedActiveVersionId` — the version the corrected copy was derived
	 * from, supplied by the caller so the guard spans the caller's whole
	 * read-correct-publish window, not just this method's own read
	 * (compare-and-swap). Any move past that baseline — a newer user publish,
	 * an unpublish, a deletion — wins, and this method returns
	 * `{ published: false, reason: 'superseded' }` having written nothing: the
	 * version row, publish history, and outbox record all live in one
	 * transaction that a guard miss rolls back. The caller must not retry —
	 * whatever superseded the baseline enqueued its own outbox record, and the
	 * next activation pass covers it. Two accepted residuals: a concurrent draft save's
	 * `updatedAt` bump can be rolled back to the value read here (the guard
	 * deliberately excludes `updatedAt` — a datetime-equality quirk would make
	 * the heal silently never land, a worse failure direction than a bounded
	 * timestamp clobber; draft content is untouched either way), and the *user*
	 * path's unguarded update can still record a stale `deactivated` version
	 * when the user wins the gap — a pre-existing property of
	 * `activateWorkflow`, not of this method.
	 */
	async publishAsSystem(
		workflowId: string,
		versionData: {
			nodes: WorkflowEntity['nodes'];
			connections: WorkflowEntity['connections'];
			nodeGroups?: WorkflowEntity['nodeGroups'];
			settings?: WorkflowHistory['settings'];
		},
		expectedActiveVersionId: string,
	): Promise<{ published: true; versionId: string } | { published: false; reason: 'superseded' }> {
		const workflow = await this.workflowRepository.findOne({ where: { id: workflowId } });
		// A missing or inactive workflow, or an active version that already moved
		// past the caller's baseline, is the same benign race as losing the guard
		// below — whatever moved the version owns the state now. The transaction
		// guard re-checks the same condition atomically; this early return just
		// skips the doomed version-row insert.
		if (
			// oxlint-disable-next-line typescript/no-deprecated
			!workflow?.active ||
			workflow.activeVersionId === null ||
			workflow.activeVersionId !== expectedActiveVersionId
		) {
			return { published: false, reason: 'superseded' };
		}

		const versionId = uuid();
		try {
			await this.workflowRepository.manager.transaction(async (trx) => {
				// The version row must precede the guarded update: `activeVersionId`'s
				// foreign key requires it. `saveVersion` swallows insert errors; a
				// missing row surfaces as a foreign-key violation on the update, which
				// rolls the transaction back.
				await this.workflowHistoryService.saveVersion(
					'n8n',
					{ versionId, ...versionData },
					workflowId,
					false,
					undefined,
					trx,
				);

				// Re-publication of the same version id in the gap (unpublish +
				// publish of the version read above) passes the guard; same id means
				// same content, so the heal is still a valid heal of the current
				// active version.
				const recorded = await this._recordPublishInTransaction(
					trx,
					null,
					workflowId,
					versionId,
					expectedActiveVersionId,
					workflow.updatedAt,
					{ onlyIfActiveVersionIs: expectedActiveVersionId },
				);
				// Roll back the version row too — a lost race must leave no trace.
				if (!recorded) throw new SystemPublishSupersededError();
			});
		} catch (error) {
			if (error instanceof SystemPublishSupersededError) {
				return { published: false, reason: 'superseded' };
			}
			throw error;
		}

		// Wake the leader now that the record is committed, so it drains without
		// waiting for the next poll cycle.
		this.workflowPublicationNotifier.requestDrain();

		await this._indexPublishedVersion(workflow, versionId, versionData.nodes);

		return { published: true, versionId };
	}

	/**
	 * Writes the index rows of a published version. Lists that filter by trigger node
	 * type read these rows. Every publish path calls this, also in processes that do not
	 * listen to events, for example `n8n import:workflow` and `n8n publish:workflow`.
	 * A failure does not stop the publish: the next `buildIndex` writes the rows.
	 */
	private async _indexPublishedVersion(
		workflow: WorkflowEntity,
		publishedVersionId: string,
		publishedNodes: INode[],
	): Promise<void> {
		try {
			await this.workflowIndexService.updateIndexForPublished(
				workflow,
				publishedVersionId,
				publishedNodes,
			);
		} catch (error) {
			this.logger.warn(`Failed to index the published version of workflow ${workflow.id}`, {
				error: ensureError(error),
			});
		}
	}

	/**
	 * Flag-branched teardown shared by user- and system-initiated deactivation.
	 * Keeping it in one place prevents the two paths from drifting apart, which
	 * is how system deactivation ended up skipping unpublishing (CAT-3814).
	 */
	private async _teardownActiveVersion(
		workflow: WorkflowEntity,
		deactivatedVersionId: string,
		userId: string | null,
	): Promise<void> {
		const workflowId = workflow.id;

		if (this.globalConfig.workflows.useWorkflowPublicationService) {
			await this._unpublishViaOutbox(userId, workflowId, deactivatedVersionId, workflow.updatedAt);
		} else {
			await this.activeWorkflowManager.remove(workflowId);

			await this.workflowRepository.update(workflowId, {
				// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
				active: false,
				activeVersionId: null,
				// workflow content did not change, so we keep updatedAt as is
				updatedAt: workflow.updatedAt,
			});

			await this.workflowPublishHistoryRepository.addRecord({
				workflowId,
				versionId: deactivatedVersionId,
				event: 'deactivated',
				userId,
			});
		}
	}

	/**
	 * Deletes a workflow and returns it.
	 *
	 * If the workflow is active this will deactivate the workflow.
	 * If the user does not have the permissions to delete the workflow this does
	 * nothing and returns void.
	 */
	async delete(
		user: User,
		workflowId: string,
		force = false,
		options?: { publicApi?: PublicApiCaller },
		ctx: OperationContext = {},
	): Promise<WorkflowEntity | undefined> {
		await this.externalHooks.run('workflow.delete', [
			workflowId,
			toWorkflowLifecycleHookActor(user),
		]);

		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:delete',
		]);

		if (!workflow) {
			return;
		}

		if (this.globalConfig.workflows.useWorkflowPublicationService) {
			if (workflow.activeVersionId !== null) {
				throw new ConflictError(
					'Cannot delete a published workflow. Unpublish it before deleting.',
				);
			}

			// Unpublishing clears `activeVersionId` synchronously but defers trigger
			// teardown to the outbox consumer, which removes the published-version
			// mapping only once teardown succeeds. That mapping's FK to the workflow
			// is RESTRICT, so deleting before it is gone would fail at the DB level.
			const pendingPublishedVersionId =
				await this.workflowPublishedVersionRepository.getPublishedVersionId(workflowId);
			if (pendingPublishedVersionId !== null) {
				throw new ConflictError(
					'Workflow is still being unpublished. Please try again in a few moments.',
				);
			}
		}

		if (!workflow.isArchived && !force) {
			throw new BadRequestError('Workflow must be archived before it can be deleted.');
		}

		// Resolved here for the same reason the hook below runs here: after the cascade the
		// `shared_workflow` rows that name the project are gone. It only attributes the activity
		// entry, so neither a missing owner row nor a failed query may fail the delete — hence the
		// non-throwing lookup, and the catch for everything it does not cover.
		let owningProject: Project | undefined;
		try {
			owningProject = await this.sharedWorkflowRepository.getWorkflowOwningProject(workflowId);
		} catch (error) {
			this.logger.warn('Failed to resolve the project owning a workflow', { workflowId, error });
		}

		// Ahead of every destructive step: the hook captures rows the delete is about
		// to cascade away, so `afterWorkflowsDeleted` can still explain what happened.
		await this.workflowMutationHooks.beforeWorkflowDeleted(workflowId, user.id);

		// oxlint-disable-next-line typescript/no-deprecated
		if (workflow.active) {
			// deactivate before deleting
			await this.activeWorkflowManager.remove(workflowId);
		}

		// Delete executions (incl. their binary and blob data) in batches before
		// the workflow row, so the FK cascade on the workflow row stays too small
		// to hit a DB statement timeout, however large the execution history.
		await this.executionPersistence.hardDeleteByWorkflowId(workflowId);

		// The workflow stops owning scheduled jobs here, and nothing in the database
		// removes them with it. Normally there are none left, since a published
		// workflow cannot be deleted and unpublishing deprovisions them. This covers
		// the paths that never published and anything an interrupted unpublish left.
		//
		// All three writes commit together. A deprovision of its own would leave a workflow
		// whose delete then failed alive with its schedules stripped.
		await this.workflowRepository.runInTransaction({}, async (trx, trxCtx) => {
			await this.durableJobProvisioner.deprovisionOwnerInTransaction(
				trx,
				this.workflowScheduledJobOwner.ref(workflowId),
			);

			// A new workflow can be created at this id once the row is gone, so allowlists lose
			// the entry in the same transaction.
			await this.workflowRepository.removeFromCallerAllowlists([workflowId], trxCtx);

			await trx.delete(WorkflowEntity, { id: workflowId });
		});

		await this.ownershipService.invalidateWorkflowProjectCacheByIds([workflowId]);

		// After the cascade, so it can see the rows the delete orphaned. Observes a
		// committed delete, so it must not throw — the module swallows its own errors.
		await this.workflowMutationHooks.afterWorkflowsDeleted([workflowId]);

		this.eventService.emit('workflow-deleted', {
			user,
			workflowId,
			workflowName: workflow.name,
			projectId: owningProject?.id,
			publicApi: options?.publicApi ?? false,
			...loginOf(ctx),
		});
		await this.externalHooks.run('workflow.afterDelete', [
			workflowId,
			toWorkflowLifecycleHookActor(user),
		]);

		return workflow;
	}

	async archive(
		user: User,
		workflowId: string,
		options?: {
			skipArchived?: boolean;
			expectedChecksum?: string;
			publicApi?: PublicApiCaller;
			source?: WorkflowActionSource;
		},
		ctx: OperationContext = {},
	): Promise<WorkflowEntity | undefined> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:delete',
		]);

		if (!workflow) {
			return;
		}

		if (workflow.isArchived) {
			if (options?.skipArchived) {
				return workflow;
			}

			throw new BadRequestError('Workflow is already archived.');
		}

		if (options?.expectedChecksum) {
			await this._detectConflicts(workflow, options.expectedChecksum);
		}

		if (workflow.activeVersionId !== null) {
			await this._teardownActiveVersion(workflow, workflow.activeVersionId, user.id);
		}

		const versionId = uuid();
		workflow.versionId = versionId;
		workflow.isArchived = true;
		// oxlint-disable-next-line typescript/no-deprecated
		workflow.active = false;
		workflow.activeVersionId = null;
		workflow.activeVersion = null;

		await this.workflowRepository.update(workflowId, {
			isArchived: true,
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
			active: false,
			activeVersion: null,
			versionId,
		});

		await this.workflowHistoryService.saveVersion(
			user,
			workflow,
			workflowId,
			false,
			options?.source,
		);

		await this.workflowMutationHooks.afterWorkflowArchived(workflowId, user.id);

		this.eventService.emit('workflow-archived', {
			user,
			workflowId,
			publicApi: options?.publicApi ?? false,
			source: options?.source,
			...loginOf(ctx),
		});
		await this.externalHooks.run('workflow.afterArchive', [
			workflowId,
			toWorkflowLifecycleHookActor(user),
		]);

		return workflow;
	}

	async unarchive(
		user: User,
		workflowId: string,
		options?: { publicApi?: PublicApiCaller; source?: WorkflowActionSource },
		ctx: OperationContext = {},
	): Promise<WorkflowEntity | undefined> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:delete',
		]);

		if (!workflow) {
			return;
		}

		if (!workflow.isArchived) {
			throw new BadRequestError('Workflow is not archived.');
		}

		const versionId = uuid();
		workflow.versionId = versionId;
		workflow.isArchived = false;

		await this.workflowRepository.update(workflowId, { isArchived: false, versionId });

		await this.workflowHistoryService.saveVersion(
			user,
			workflow,
			workflowId,
			false,
			options?.source,
		);

		this.eventService.emit('workflow-unarchived', {
			user,
			workflowId,
			publicApi: options?.publicApi ?? false,
			source: options?.source,
			...loginOf(ctx),
		});
		await this.externalHooks.run('workflow.afterUnarchive', [
			workflowId,
			toWorkflowLifecycleHookActor(user),
		]);

		return workflow;
	}

	async archiveForPublicApi(
		user: User,
		workflowId: string,
		client: PublicApiClient,
		ctx: OperationContext = {},
	): Promise<WorkflowEntity | undefined> {
		return await this.archive(user, workflowId, { skipArchived: true, publicApi: client }, ctx);
	}

	async unarchiveForPublicApi(
		user: User,
		workflowId: string,
		client: PublicApiClient,
		ctx: OperationContext = {},
	): Promise<WorkflowEntity | undefined> {
		return await this.unarchive(user, workflowId, { publicApi: client }, ctx);
	}

	async deleteForPublicApi(
		user: User,
		workflowId: string,
		client: PublicApiClient,
		ctx: OperationContext = {},
	): Promise<WorkflowEntity | undefined> {
		// The public API deletes without requiring the workflow to be archived first.
		return await this.delete(user, workflowId, true, { publicApi: client }, ctx);
	}

	async getWorkflowScopes(user: User, workflowId: string): Promise<Scope[]> {
		const userProjectRelations = await this.projectService.getProjectRelationsForUser(user);
		const shared = await this.sharedWorkflowRepository.find({
			where: {
				projectId: In([...new Set(userProjectRelations.map((pr) => pr.projectId))]),
				workflowId,
			},
		});
		return this.roleService.combineResourceScopes('workflow', user, shared, userProjectRelations);
	}

	async emitWorkflowExecuted(user: User, workflow: WorkflowEntity, executionId: string) {
		const { projectId, projectName } = await getWorkflowProjectDetailsSafe(
			this.ownershipService,
			workflow.id,
		);

		this.eventService.emit('workflow-executed', {
			user: toUserLike(user),
			workflowId: workflow.id,
			workflowName: workflow.name,
			executionId,
			projectId,
			projectName,
			source: 'user-manual',
		});
	}

	/**
	 * Transfers all workflows owned by a project to another one.
	 * This has only been tested for personal projects. It may need to be amended
	 * for team projects.
	 **/
	async transferAll(fromProjectId: string, toProjectId: string, trx?: EntityManager) {
		trx = trx ?? this.workflowRepository.manager;

		// Get all shared workflows for both projects.
		const allSharedWorkflows = await trx.findBy(SharedWorkflow, {
			projectId: In([fromProjectId, toProjectId]),
		});
		const sharedWorkflowsOfFromProject = allSharedWorkflows.filter(
			(sw) => sw.projectId === fromProjectId,
		);

		// For all workflows that the from-project owns transfer the ownership to
		// the to-project.
		// This will override whatever relationship the to-project already has to
		// the resources at the moment.

		const ownedWorkflowIds = sharedWorkflowsOfFromProject
			.filter((sw) => sw.role === 'workflow:owner')
			.map((sw) => sw.workflowId);

		await this.sharedWorkflowRepository.makeOwner(ownedWorkflowIds, toProjectId, trx);

		// Delete the relationship to the from-project.
		await this.sharedWorkflowRepository.deleteByIds(ownedWorkflowIds, fromProjectId, trx);

		// Transfer relationships that are not `workflow:owner`.
		// This will NOT override whatever relationship the from-project already
		// has to the resource at the moment.
		const sharedWorkflowIdsOfTransferee = allSharedWorkflows
			.filter((sw) => sw.projectId === toProjectId)
			.map((sw) => sw.workflowId);

		// All resources that are shared with the from-project, but not with the
		// to-project.
		const sharedWorkflowsToTransfer = sharedWorkflowsOfFromProject.filter(
			(sw) =>
				sw.role !== 'workflow:owner' && !sharedWorkflowIdsOfTransferee.includes(sw.workflowId),
		);

		await trx.insert(
			SharedWorkflow,
			sharedWorkflowsToTransfer.map((sw) => ({
				workflowId: sw.workflowId,
				projectId: toProjectId,
				role: sw.role,
			})),
		);

		// Caller must invalidate the workflow-project cache for these IDs after the
		// surrounding transaction commits, since their owner project has changed.
		return ownedWorkflowIds;
	}

	async getWorkflowsWithNodesIncluded(user: User, nodeTypes: string[], includeNodes = false) {
		const foundWorkflows = await this.workflowRepository.findWorkflowsWithNodeType(
			nodeTypes,
			includeNodes,
		);

		let { workflows } = await this.workflowRepository.getManyAndCount(
			foundWorkflows.map((w) => w.id),
		);

		if (hasSharing(workflows)) {
			workflows = await this.processSharedWorkflows(workflows);
		}

		const withScopes = await this.addUserScopes(workflows, user);

		this.cleanupSharedField(withScopes);

		return withScopes.map((workflow) => {
			const nodes = includeNodes
				? (foundWorkflows.find((w) => w.id === workflow.id)?.nodes ?? [])
				: undefined;

			return { resourceType: 'workflow', ...workflow, ...(includeNodes ? { nodes } : {}) };
		});
	}

	async _detectConflicts(dbWorkflow: WorkflowEntity, expectedChecksum: string) {
		const currentChecksum = await calculateWorkflowChecksum(dbWorkflow);

		if (expectedChecksum !== currentChecksum) {
			throw new ConflictError(
				'Your most recent changes may be lost, because someone else just updated this workflow. Open this workflow in a new tab to see those new updates.',
			);
		}
	}

	async _validateNodes(workflowId: string, nodes: INode[], connections: IConnections) {
		const nodesToValidate = nodes.reduce<INodes>((acc, node) => {
			acc[node.name] = node;
			return acc;
		}, {});

		const validation = await this.workflowValidationService.validateForActivation(
			nodesToValidate,
			connections,
			this.nodeTypes,
		);

		if (!validation.isValid) {
			this.logger.warn('Workflow activation failed validation', {
				workflowId,
				error: validation.error,
			});
			throw new WorkflowValidationError(validation.error ?? 'Workflow validation failed');
		}
	}

	private _validateTriggerNodeIds(workflowId: string, version: WorkflowHistory) {
		const validation = this.workflowValidationService.validateTriggerNodeIds(
			getEnabledTriggerNodes(version, this.nodeTypes),
		);

		if (!validation.isValid) {
			this.logger.warn('Workflow activation failed trigger node id validation', {
				workflowId,
				error: validation.error,
			});
			throw new WorkflowValidationError(validation.error ?? 'Trigger node id validation failed');
		}
	}

	private async _validateDynamicCredentials(
		workflowId: string,
		nodes: INode[],
		workflowSettings?: IWorkflowSettings,
	) {
		const validation = await this.workflowValidationService.validateDynamicCredentials(
			nodes,
			this.nodeTypes,
			workflowSettings,
		);

		if (!validation.isValid) {
			this.logger.warn('Workflow activation failed dynamic credentials validation', {
				workflowId,
				error: validation.error,
			});
			throw new WorkflowValidationError(
				validation.error ?? 'Dynamic credentials validation failed',
			);
		}
	}

	private async _validatePublisherCredentialAccess(workflowId: string, user: User, nodes: INode[]) {
		const validation = await this.workflowValidationService.validatePublisherCredentialAccess(
			user,
			nodes,
			workflowId,
		);

		if (!validation.isValid) {
			this.logger.warn('Workflow activation failed publisher credential access validation', {
				workflowId,
				userId: user.id,
				error: validation.error,
			});
			throw new WorkflowValidationError(
				validation.error ?? 'Publisher credential access validation failed',
			);
		}
	}

	/**
	 * Calculates which workflow settings changed between two versions.
	 * Returns an object with { settingKey: { from, to } } for each changed setting,
	 * or undefined if no settings changed.
	 */
	private calculateSettingsChanges(
		previousSettings: IWorkflowSettings | undefined,
		newSettings: IWorkflowSettings | undefined,
	): Record<string, { from: JsonValue; to: JsonValue }> | undefined {
		const changes: Record<string, { from: JsonValue; to: JsonValue }> = {};

		const prev = previousSettings ?? {};
		const next = newSettings ?? {};

		// Get all unique keys from both previous and new settings
		const allKeys = new Set([...Object.keys(prev), ...Object.keys(next)]);

		for (const key of allKeys) {
			const prevValue = prev[key as keyof IWorkflowSettings];
			const nextValue = next[key as keyof IWorkflowSettings];

			if (!isEqual(prevValue, nextValue)) {
				const from: JsonValue = prevValue ?? null;
				const to: JsonValue = nextValue ?? null;
				changes[key] = { from, to };
			}
		}

		return Object.keys(changes).length > 0 ? changes : undefined;
	}

	/**
	 * Validates that all sub-workflow references in a workflow are published.
	 * Prevents publishing a parent workflow that references draft-only sub-workflows.
	 *
	 * Note: A published workflow could still end up referencing draft-only sub-workflows if:
	 * - A referenced sub-workflow gets unpublished after the parent workflow was published
	 * - The workflow ID is provided via an expression (e.g., ={{ $json.workflowId }})
	 * - The workflow source is not 'database' (e.g., URL, parameter, localFile)
	 *
	 * In these cases, the invariant is enforced at execution time, where the workflow will
	 * fail with a clear error message if the sub-workflow is not published (for production
	 * executions) or not found.
	 */
	private async _validateSubWorkflowReferences(workflowId: string, nodes: INode[]) {
		const validation = await this.workflowValidationService.validateSubWorkflowReferences(
			workflowId,
			nodes,
		);

		if (!validation.isValid) {
			this.logger.warn('Workflow activation failed sub-workflow validation', {
				workflowId,
				error: validation.error,
				invalidReferences: validation.invalidReferences,
			});
			throw new WorkflowValidationError(validation.error ?? 'Sub-workflow validation failed');
		}
	}

	/**
	 * Atomically records the requested version and enqueues an outbox record.
	 * The publication outbox consumer reapplies the triggers and advances the
	 * published version asynchronously, so we do not touch the active workflow
	 * manager here.
	 */
	private async _publishViaOutbox(
		userId: string | null,
		workflowId: string,
		versionIdToActivate: string,
		previousActiveVersionId: string | null,
		updatedAt: Date,
	): Promise<void> {
		await this.workflowRepository.manager.transaction(async (trx) => {
			await this._recordPublishInTransaction(
				trx,
				userId,
				workflowId,
				versionIdToActivate,
				previousActiveVersionId,
				updatedAt,
			);
		});

		// Wake the leader now that the record is committed, so it drains without
		// waiting for the next poll cycle.
		this.workflowPublicationNotifier.requestDrain();
	}

	/**
	 * Writes one publish into an open transaction: the workflow-row update, the
	 * publish-history records, and the outbox record. With
	 * `onlyIfActiveVersionIs`, the row update — this method's first write — is
	 * guarded on the active version still being that value; a miss returns
	 * `false` without writing anything further, and the caller owns rolling
	 * back whatever it wrote earlier in the same transaction.
	 */
	private async _recordPublishInTransaction(
		trx: EntityManager,
		userId: string | null,
		workflowId: string,
		versionIdToActivate: string,
		previousActiveVersionId: string | null,
		updatedAt: Date,
		options?: { onlyIfActiveVersionIs: string },
	): Promise<boolean> {
		const result = await trx.update(
			WorkflowEntity,
			options === undefined
				? { id: workflowId }
				: { id: workflowId, activeVersionId: options.onlyIfActiveVersionIs },
			{
				activeVersionId: versionIdToActivate,
				// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
				active: true,
				// workflow content did not change, so we keep updatedAt as is
				updatedAt,
			},
		);

		// A miss means a concurrent publish or unpublish moved the active version
		// since the caller's read.
		if (options !== undefined && (result.affected ?? 0) === 0) {
			return false;
		}

		if (previousActiveVersionId) {
			await this.workflowPublishHistoryRepository.addRecord(
				{
					workflowId,
					versionId: previousActiveVersionId,
					event: 'deactivated',
					userId,
				},
				trx,
			);
		}

		await this.workflowPublishHistoryRepository.addRecord(
			{
				workflowId,
				versionId: versionIdToActivate,
				event: 'activated',
				userId,
			},
			trx,
		);

		await this.outboxRepository.enqueue(
			workflowId,
			versionIdToActivate,
			WorkflowPublicationReason.Publish,
			trx,
		);

		return true;
	}

	/**
	 * Nulls the active version and enqueues an unpublish outbox record in a single
	 * transaction. They must commit together: otherwise the consumer could claim
	 * the record while the workflow still looks active and handle it as a publish.
	 */
	private async _unpublishViaOutbox(
		userId: string | null,
		workflowId: string,
		deactivatedVersionId: string,
		updatedAt: Date,
	): Promise<void> {
		await this.workflowRepository.manager.transaction(async (trx) => {
			await trx.update(
				WorkflowEntity,
				{ id: workflowId },
				{
					// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
					active: false,
					activeVersionId: null,
					// workflow content did not change, so we keep updatedAt as is
					updatedAt,
				},
			);

			await this.workflowPublishHistoryRepository.addRecord(
				{
					workflowId,
					versionId: deactivatedVersionId,
					event: 'deactivated',
					userId,
				},
				trx,
			);

			await this.outboxRepository.enqueue(
				workflowId,
				deactivatedVersionId,
				WorkflowPublicationReason.Publish,
				trx,
			);
		});

		// Wake the leader now that the record is committed, so it drains without
		// waiting for the next poll cycle.
		this.workflowPublicationNotifier.requestDrain();
	}

	/**
	 * Replace all tag mappings on a workflow. Missing tag IDs surface as NotFoundError.
	 */
	async updateWorkflowTags(user: User, workflowId: string, tagIds: string[]) {
		const workflow = await this.workflowFinderService.findWorkflowForUser(workflowId, user, [
			'workflow:update',
		]);

		if (!workflow) {
			throw new NotFoundError('Not Found');
		}

		try {
			await this.workflowTagMappingRepository.overwriteTaggings(workflowId, tagIds);
		} catch (error) {
			if (error instanceof QueryFailedError) {
				throw new NotFoundError('Some tags not found');
			}
			throw error;
		}

		return await this.tagService.getAllByWorkflowId(workflowId);
	}
}
