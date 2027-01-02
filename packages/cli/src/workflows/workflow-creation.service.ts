import {
	isGeneratedWorkflowId,
	isValidSourceWorkflowId,
	type CustomFieldValuesInput,
	type RedactionFloor,
} from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { EventService, CredentialsFinderService, loginOf } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import {
	chunkIds,
	type EntityManager,
	type User,
	type Project,
	type Folder,
	type OperationContext,
	type TagEntity,
	ProjectRepository,
	SharedWorkflow,
	SharedWorkflowRepository,
	TagRepository,
	TransactionRunner,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Service } from '@n8n/di';
import type { Scope } from '@n8n/permissions';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { PROJECT_ROOT } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	InternalServerError,
	NotFoundError,
} from '@n8n/errors';
import { WorkflowValidationError } from '@/errors/response-errors/workflow-validation.error';
import { UninspectableSubworkflowSourceError } from '@/errors/uninspectable-subworkflow-source.error';
import type { WorkflowActionSource } from '@/events/maps/relay.event-map';
import { ExternalHooks, toWorkflowLifecycleHookActor } from '@/external-hooks';
import { validateEntity } from '@/generic-helpers';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { policyForFloor, policyMeetsFloor } from '@/modules/redaction/redaction-policy';
import { WorkflowIndexService } from '@/modules/workflow-index';
import { NodeTypes } from '@/node-types';
import { userHasScopes } from '@/permissions.ee/check-access';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { PublicApiCaller } from '@/public-api/public-api-client';
import { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';
import { FolderService } from '@/services/folder.service';
import { ProjectService } from '@/services/project.service.ee';
import { TagService } from '@/services/tag.service';
import * as WorkflowHelpers from '@/workflow-helpers';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';

import { DeprecatedNodesValidationService } from './deprecated-nodes-validation.service';
import { NodeGroupRulesFlagGate } from './node-group-rules-flag-gate';
import { assertWorkflowImportRoot, dropRedactionPolicy } from './utils';
import { WorkflowEngineDefaults } from './workflow-engine-defaults';
import { WorkflowFinderService } from './workflow-finder.service';
import { WorkflowHistoryService } from './workflow-history/workflow-history.service';
import { WorkflowValidationService } from './workflow-validation.service';
import { EnterpriseWorkflowService } from './workflow.service.ee';

export interface WorkflowCreateBatchContext {
	project: Project;
	allowedCredentialIds: Set<string>;
	checkedCredentialIds: Set<string>;
	/**
	 * Referenced ids that a package import leaves unresolved, and that no credential has. Each
	 * create checks its own ids again and removes an id that a credential now has.
	 */
	missingCredentialIds: Set<string>;
	credentialResolutionCache: WorkflowHelpers.ReplaceInvalidCredentialsCache;
	redactionFloor: RedactionFloor;
	autoExposeNewWorkflows: boolean;
}

interface WorkflowCreateOptions {
	tagIds?: string[];
	parentFolderId?: string;
	projectId?: string;
	sourceWorkflowId?: string;
	autosaved?: boolean;
	uiContext?: string;
	publicApi?: PublicApiCaller;
	source?: WorkflowActionSource;
	versionName?: string;
	versionDescription?: string;
	/** For a caller that fills the workflow in a following update, which writes the first real version. */
	skipHistoryVersion?: boolean;
	batchContext?: WorkflowCreateBatchContext;
	customFields?: CustomFieldValuesInput;
}

interface WorkflowImportCreate {
	workflow: WorkflowEntity;
	sourceWorkflowId: string;
	parentFolderId?: string;
	tagIds?: string[];
}

type WorkflowSettingsContext =
	| { transactionManager: EntityManager; autoExposeNewWorkflows?: boolean }
	| { ctx: OperationContext; autoExposeNewWorkflows: boolean };

@Service()
export class WorkflowCreationService {
	constructor(
		private readonly logger: Logger,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly tagService: TagService,
		private readonly workflowHistoryService: WorkflowHistoryService,
		private readonly externalHooks: ExternalHooks,
		private readonly projectService: ProjectService,
		private readonly eventService: EventService,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly licenseState: LicenseState,
		private readonly projectRepository: ProjectRepository,
		private readonly tagRepository: TagRepository,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly folderService: FolderService,
		private readonly enterpriseWorkflowService: EnterpriseWorkflowService,
		private readonly nodeTypes: NodeTypes,
		private readonly workflowValidationService: WorkflowValidationService,
		private readonly instanceRedactionEnforcementService: InstanceRedactionEnforcementService,
		private readonly workflowHookContextService: WorkflowHookContextService,
		private readonly mcpSettingsService: McpSettingsService,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly nodeGroupRulesFlagGate: NodeGroupRulesFlagGate,
		private readonly deprecatedNodesValidationService: DeprecatedNodesValidationService,
		private readonly workflowEngineDefaults: WorkflowEngineDefaults,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly customFieldValues: CustomFieldValuesProxyService,
		private readonly workflowIndexService: WorkflowIndexService,
		private readonly txRunner: TransactionRunner,
	) {}

	/**
	 * Returns the credentials in `credentialIds` that `user` may save in a new workflow.
	 * In a team project, this ignores instance-wide grants, as a run does.
	 * Owners and admins are implicit team project members, so they keep access.
	 */
	private async findCredentialIdsUserMaySave(
		credentialIds: string[],
		user: User,
		project: Pick<Project, 'type'>,
	): Promise<Set<string>> {
		const scopes: Scope[] = ['credential:read'];
		return project.type === 'team'
			? await this.credentialsFinderService.findCredentialIdsWithScopeForUser(
					credentialIds,
					user,
					scopes,
					{ ignoreGlobalOverride: true, excludeSeeOnlyRoles: true },
				)
			: await this.credentialsFinderService.findCredentialIdsWithScopeForUser(
					credentialIds,
					user,
					scopes,
					{ excludeSeeOnlyRoles: true },
				);
	}

	async prepareBatchContext(
		user: User,
		projectId: string,
		parentFolderIds: string[],
		workflows: WorkflowEntity[],
		credentialBindings: ReadonlyMap<string, string>,
		/**
		 * Credential ids that a package import leaves unresolved. A node can reference one of them
		 * while this instance holds no credential with the id.
		 */
		allowMissingCredentialIds: ReadonlySet<string> = new Set(),
	): Promise<WorkflowCreateBatchContext> {
		const project = await this.projectService.getProjectWithScope(user, projectId, [
			'workflow:create',
		]);
		if (!project) {
			if (!(await this.projectRepository.exists({ where: { id: projectId } }))) {
				throw new NotFoundError('Project not found');
			}
			throw new ForbiddenError(
				"You don't have the permissions to save the workflow in this project.",
			);
		}

		await this.findBatchFolders(parentFolderIds, projectId);

		const referencedCredentialIds = new Set<string>();
		for (const workflow of workflows) {
			const { ids } = this.enterpriseWorkflowService.collectCredentialReferences(workflow);
			for (const id of ids) referencedCredentialIds.add(credentialBindings.get(id) ?? id);
		}
		const validatedCredentialIds = new Set(credentialBindings.values());
		const credentialIdsToCheck = [...referencedCredentialIds].filter(
			(id) => !validatedCredentialIds.has(id),
		);

		const [redactionFloor, autoExposeNewWorkflows, accessibleCredentialIds] = await Promise.all([
			this.readActiveRedactionFloor(),
			this.readAutoExposeNewWorkflows(),
			this.findCredentialIdsUserMaySave(credentialIdsToCheck, user, project),
		]);
		const unresolvedCredentialIds = credentialIdsToCheck.filter((id) =>
			allowMissingCredentialIds.has(id),
		);
		const missingCredentialIds =
			unresolvedCredentialIds.length > 0
				? await this.enterpriseWorkflowService.findMissingCredentialIds(unresolvedCredentialIds)
				: [];
		const allowedCredentialIds = new Set([...validatedCredentialIds, ...accessibleCredentialIds]);
		for (const id of missingCredentialIds) allowedCredentialIds.add(id);

		return {
			project,
			allowedCredentialIds,
			checkedCredentialIds: new Set([...validatedCredentialIds, ...referencedCredentialIds]),
			missingCredentialIds: new Set(missingCredentialIds),
			credentialResolutionCache: new Map(),
			redactionFloor,
			autoExposeNewWorkflows,
		};
	}

	private assertPresetIdAllowed(id: string, source: WorkflowActionSource) {
		// A package import keeps the id of the source instance, which can be a legacy or UUID id.
		if (source === 'import' || this.workflowsConfig.allowCustomIds) {
			if (!isValidSourceWorkflowId(id)) throw new BadRequestError('Invalid workflow id');
			return;
		}

		if (!isGeneratedWorkflowId(id)) {
			throw new BadRequestError(
				'Custom workflow ids are disabled. Remove the id, or set N8N_WORKFLOWS_ALLOW_CUSTOM_IDS=true.',
			);
		}
	}

	private async findBatchFolders(
		parentFolderIds: string[],
		projectId: string,
		ctx?: OperationContext,
	) {
		const uniqueFolderIds = [...new Set(parentFolderIds)].filter((id) => id !== PROJECT_ROOT);
		const folders = await this.folderService.getFoldersByIds(uniqueFolderIds, ctx);
		const parentFolders = new Map(
			folders
				.filter(
					(folder) => folder.homeProject.id === projectId && folder.resourceType === 'workflow',
				)
				.map((folder) => [folder.id, folder]),
		);
		const missingFolderId = uniqueFolderIds.find((id) => !parentFolders.has(id));
		if (missingFolderId) {
			if (ctx?.trx) {
				throw new ConflictError('A destination folder changed or is in use. Try the import again.');
			}
			throw new NotFoundError(`Could not find the folder: ${missingFolderId}`);
		}

		return parentFolders;
	}

	private async prepareWorkflow(
		user: User,
		newWorkflow: WorkflowEntity,
		{
			tagIds,
			parentFolderId,
			projectId,
			sourceWorkflowId,
			publicApi = false,
			source = 'ui',
			batchContext,
		}: WorkflowCreateOptions,
	) {
		if (newWorkflow.id) this.assertPresetIdAllowed(newWorkflow.id, source);

		// Ensure workflow is created as inactive
		// oxlint-disable-next-line typescript/no-deprecated
		newWorkflow.active = false;
		newWorkflow.versionId = uuid();
		newWorkflow.parentFolder = null;

		newWorkflow.sourceWorkflowId = sourceWorkflowId ?? null;

		await validateEntity(newWorkflow);

		if (tagIds?.length) {
			newWorkflow.tags = await this.tagRepository.findMany(tagIds);
		}

		// Resolve target project and require workflow:create before credential checks
		const effectiveProjectId =
			batchContext?.project.id ??
			projectId ??
			(await this.projectRepository.getPersonalProjectForUserOrFail(user.id)).id;

		const project: Project | null =
			batchContext?.project ??
			(await this.projectService.getProjectWithScope(user, effectiveProjectId, [
				'workflow:create',
			]));
		if (!project) {
			if (!(await this.projectRepository.exists({ where: { id: effectiveProjectId } }))) {
				throw new NotFoundError('Project not found');
			}
			const message = "You don't have the permissions to save the workflow in this project.";
			if (publicApi) {
				throw new ForbiddenError(message);
			}
			throw new BadRequestError(message);
		}

		const absentCredentialIds = batchContext
			? await this.refreshMissingCredentialIds(newWorkflow, batchContext)
			: undefined;

		await WorkflowHelpers.replaceInvalidCredentials(
			newWorkflow,
			effectiveProjectId,
			batchContext?.credentialResolutionCache,
			batchContext?.missingCredentialIds,
		);

		// The resolution can put an id on a reference that had none, so check the new ids too.
		if (batchContext) {
			await this.refreshMissingCredentialIds(newWorkflow, batchContext, absentCredentialIds);
		}

		WorkflowHelpers.addNodeIds(newWorkflow);
		WorkflowHelpers.resolveNodeWebhookIds(newWorkflow, this.nodeTypes);
		WorkflowHelpers.validateWorkflowStructure(newWorkflow);
		// Only a workflow with groups needs the flags.
		const rules = newWorkflow.nodeGroups?.length
			? await this.nodeGroupRulesFlagGate.getEnabledRules(user)
			: {};

		WorkflowHelpers.validateWorkflowNodeGroups(
			newWorkflow,
			WorkflowHelpers.makeGetNodeTypeForGrouping(this.nodeTypes),
			rules,
		);
		this.deprecatedNodesValidationService.validateOnCreate(newWorkflow.nodes, newWorkflow.id);

		if (parentFolderId && parentFolderId !== PROJECT_ROOT) {
			if (!batchContext) {
				await this.findParentFolderInProjectOrFail(parentFolderId, effectiveProjectId);
			}
		}

		if ('pinData' in newWorkflow) {
			WorkflowHelpers.validatePinDataSize(newWorkflow);
		}

		if (this.licenseState.isSharingLicensed()) {
			// This is a new workflow, so we simply check if the user has access to
			// all used credentials
			const {
				ids: credentialIds,
				hasUnresolved,
				hasUninspectableSource,
			} = this.enterpriseWorkflowService.collectCredentialReferences(newWorkflow);
			if (batchContext) {
				const uncheckedIds = [...credentialIds].filter(
					(id) => !batchContext.checkedCredentialIds.has(id),
				);
				if (uncheckedIds.length > 0) {
					const accessibleIds = await this.findCredentialIdsUserMaySave(
						uncheckedIds,
						user,
						project,
					);
					for (const id of uncheckedIds) batchContext.checkedCredentialIds.add(id);
					for (const id of accessibleIds) batchContext.allowedCredentialIds.add(id);
				}
			}
			const accessibleCredentialIds =
				batchContext?.allowedCredentialIds ??
				(credentialIds.size === 0
					? new Set<string>()
					: await this.findCredentialIdsUserMaySave([...credentialIds], user, project));

			try {
				this.enterpriseWorkflowService.validateCredentialPermissionsToUser(
					newWorkflow,
					hasUnresolved ? new Set() : accessibleCredentialIds,
					{
						allowUninspectableSource:
							hasUninspectableSource && this.enterpriseWorkflowService.canUseEveryCredential(user),
					},
				);
			} catch (error) {
				if (error instanceof UninspectableSubworkflowSourceError) {
					throw new BadRequestError(error.message);
				}
				throw new BadRequestError(
					'The workflow you are trying to save contains credentials that are not shared with you',
				);
			}
		}

		// Reject illegal credential-to-node bindings before persisting
		const restrictionValidation = this.workflowValidationService.validateCredentialNodeRestrictions(
			newWorkflow.nodes,
		);
		if (!restrictionValidation.isValid) {
			throw new WorkflowValidationError(
				restrictionValidation.error ?? 'Credential binding is not allowed.',
			);
		}

		// Run external hook after all validation has passed, right before persisting
		await this.externalHooks.run('workflow.create', [
			newWorkflow,
			this.workflowHookContextService,
			toWorkflowLifecycleHookActor(user),
		]);

		// Gate the save on policy before persisting, so the author learns about a violation
		// while editing rather than at runtime. No stored workflow: this one is new.
		// The clearance binds to the node hash while the row has no id, so nothing below
		// may touch `newWorkflow.nodes` — the sealed write would reject it.
		const cleared = await this.policyEnforcementService.enforceWorkflowSave(
			{
				workflow: { id: newWorkflow.id ?? null, name: newWorkflow.name, nodes: newWorkflow.nodes },
				storedWorkflow: null,
				projectId: effectiveProjectId,
			},
			{ kind: 'user', user },
		);

		const floor = batchContext?.redactionFloor ?? (await this.readActiveRedactionFloor());

		return { cleared, floor, effectiveProjectId };
	}

	private async checkCreateScope(
		user: User,
		effectiveProjectId: string,
		publicApi: PublicApiCaller,
		ctx: OperationContext,
	) {
		const project = await this.projectService.getProjectWithScope(
			user,
			effectiveProjectId,
			['workflow:create'],
			ctx,
		);

		if (project === null) {
			const message = "You don't have the permissions to save the workflow in this project.";
			if (publicApi) {
				throw new ForbiddenError(message);
			}
			throw new BadRequestError(message);
		}

		return project;
	}

	private async applySettings(
		newWorkflow: WorkflowEntity,
		user: User,
		effectiveProjectId: string,
		floor: RedactionFloor,
		context: WorkflowSettingsContext,
	) {
		await this.resolveRedactionPolicyOnCreate(
			newWorkflow,
			user,
			effectiveProjectId,
			context,
			floor,
		);

		await this.resolveMcpExposureOnCreate(newWorkflow, context);

		newWorkflow.settings = this.workflowEngineDefaults.applyTo(newWorkflow.settings);
	}

	async createWorkflow(
		user: User,
		newWorkflow: WorkflowEntity,
		options: WorkflowCreateOptions = {},
		ctx: OperationContext = {},
	): Promise<WorkflowEntity> {
		const {
			tagIds,
			parentFolderId,
			autosaved = false,
			uiContext,
			publicApi = false,
			source = 'ui',
			versionName,
			versionDescription,
			skipHistoryVersion = false,
			batchContext,
			customFields,
		} = options;

		const { cleared, floor, effectiveProjectId } = await this.prepareWorkflow(
			user,
			newWorkflow,
			options,
		);
		const { savedWorkflow, project } = await this.workflowRepository.runInTransaction(
			{ policyCleared: cleared },
			async (transactionManager, trxCtx) => {
				const project = await this.checkCreateScope(user, effectiveProjectId, publicApi, trxCtx);
				await this.applySettings(newWorkflow, user, project.id, floor, {
					transactionManager,
					autoExposeNewWorkflows: batchContext?.autoExposeNewWorkflows,
				});

				if (parentFolderId && parentFolderId !== PROJECT_ROOT) {
					if (batchContext) {
						const folders = await this.findBatchFolders([parentFolderId], project.id, trxCtx);
						newWorkflow.parentFolder = folders.get(parentFolderId) ?? null;
					} else {
						newWorkflow.parentFolder = await this.findParentFolderInProjectOrFail(
							parentFolderId,
							project.id,
							transactionManager,
						);
					}
				}

				const workflow = await this.workflowRepository.createContent(newWorkflow, trxCtx);

				const newSharedWorkflow = this.sharedWorkflowRepository.create({
					role: 'workflow:owner',
					projectId: project.id,
					workflow,
				});

				await transactionManager.save<SharedWorkflow>(newSharedWorkflow);

				if (customFields) {
					await this.customFieldValues.write('workflow', workflow.id, customFields, trxCtx, {
						isNew: true,
					});
				}

				if (!skipHistoryVersion) {
					await this.workflowHistoryService.saveVersion(
						user,
						workflow,
						workflow.id,
						autosaved,
						source,
						transactionManager,
						versionName || versionDescription
							? { name: versionName, description: versionDescription }
							: undefined,
					);
				}

				const savedWorkflow = await this.workflowFinderService.findWorkflowForUser(
					workflow.id,
					user,
					['workflow:read'],
					{
						em: transactionManager,
						includeTags: true,
						includeParentFolder: true,
						includeActiveVersion: true,
					},
				);
				return { savedWorkflow, project };
			},
		);

		if (!savedWorkflow) {
			this.logger.error('Failed to create workflow', { userId: user.id });
			throw new InternalServerError('Failed to save workflow');
		}

		if (tagIds && savedWorkflow.tags) {
			savedWorkflow.tags = this.tagService.sortByRequestOrder(savedWorkflow.tags, {
				requestOrder: tagIds,
			});
		}

		await this.runAfterCreateHook(savedWorkflow, user);
		this.eventService.emit('workflow-created', {
			user,
			workflow: newWorkflow,
			publicApi,
			projectId: project.id,
			projectType: project.type,
			uiContext,
			source,
			...loginOf(ctx),
		});

		return savedWorkflow;
	}

	private hasCreationHooks() {
		return (
			this.externalHooks.hasHook('workflow.create') ||
			this.externalHooks.hasHook('workflow.afterCreate')
		);
	}

	private async runAfterCreateHook(workflow: WorkflowEntity, user: User) {
		await this.externalHooks.run('workflow.afterCreate', [
			workflow,
			this.workflowHookContextService,
			toWorkflowLifecycleHookActor(user),
		]);
	}

	/** Insert one batch in request order. Keep the per-workflow lifecycle for external hooks. */
	async createWorkflowsFromImport(
		user: User,
		entries: WorkflowImportCreate[],
		batchContext: WorkflowCreateBatchContext,
		publicApi: PublicApiCaller,
		ctx: OperationContext = {},
	): Promise<WorkflowEntity[]> {
		assertWorkflowImportRoot(ctx);
		const projectId = batchContext.project.id;
		const options = { projectId, publicApi, batchContext, source: 'import' as const };
		// A hook can read prior writes. An unresolved ID needs a fresh lookup at each save.
		const hasHooks = this.hasCreationHooks();
		if (entries.length === 1 || batchContext.missingCredentialIds.size > 0 || hasHooks) {
			const results: WorkflowEntity[] = [];
			for (const { workflow, ...entry } of entries) {
				batchContext.credentialResolutionCache.clear();
				// A hook can modify parameters that the importer shares with the plan.
				if (hasHooks) workflow.nodes = structuredClone(workflow.nodes);
				results.push(await this.createWorkflow(user, workflow, { ...options, ...entry }, ctx));
			}
			return results;
		}

		// Credentials can change between two transactions in the same import.
		batchContext.credentialResolutionCache = await WorkflowHelpers.cacheImportCredentialNames(
			entries.map(({ workflow }) => workflow),
			batchContext.allowedCredentialIds,
		);
		const allTagIds = [...new Set(entries.flatMap((entry) => entry.tagIds ?? []))];
		const tags = new Map<string, TagEntity>();
		for (const ids of chunkIds(allTagIds)) {
			for (const tag of await this.tagRepository.findMany(ids)) tags.set(tag.id, tag);
		}

		const prepared: { workflow: WorkflowEntity; cleared: PolicyCleared<'workflowSave'> }[] = [];
		for (const { workflow, sourceWorkflowId, tagIds } of entries) {
			if (tagIds?.length) {
				workflow.tags = tagIds.flatMap((id) => tags.get(id) ?? []);
			}
			const { cleared } = await this.prepareWorkflow(user, workflow, {
				...options,
				sourceWorkflowId,
			});
			prepared.push({ workflow, cleared });
		}

		await WorkflowHelpers.assertImportCredentialNamesCurrent(
			prepared.map(({ workflow }) => workflow),
			batchContext.credentialResolutionCache,
		);
		const { workflows, project, draftIndexed } = await this.txRunner.run(ctx, async (trxCtx) => {
			const project = await this.checkCreateScope(user, projectId, publicApi, trxCtx);
			for (const { workflow } of entries) {
				await this.applySettings(workflow, user, projectId, batchContext.redactionFloor, {
					ctx: trxCtx,
					autoExposeNewWorkflows: batchContext.autoExposeNewWorkflows,
				});
			}

			const folders = await this.findBatchFolders(
				entries.flatMap(({ parentFolderId }) => (parentFolderId ? [parentFolderId] : [])),
				projectId,
				trxCtx,
			);
			for (const { workflow, parentFolderId } of entries) {
				workflow.parentFolder = parentFolderId ? (folders.get(parentFolderId) ?? null) : null;
			}

			await this.workflowRepository.createManyWithOwner(prepared, projectId, trxCtx);
			const workflows = prepared.map(({ workflow }) => workflow);
			await this.workflowHistoryService.saveImportedVersions(user, workflows, 'import', trxCtx);

			const metadata = await this.workflowFinderService.findNewWorkflowMetadataForUser(
				user,
				workflows.map(({ id }) => id),
				trxCtx,
			);
			for (const workflow of workflows) {
				const defaults = metadata.get(workflow.id);
				if (!defaults) throw new InternalServerError('Failed to save workflow');
				Object.assign(workflow, defaults, { activeVersion: null });
			}
			const draftIndexed = await this.workflowIndexService.indexNewWorkflows(workflows, trxCtx);
			return { workflows, project, draftIndexed };
		});

		for (const workflow of workflows) {
			// A hook can register while the transaction commits.
			if (this.externalHooks.hasHook('workflow.afterCreate')) {
				workflow.nodes = structuredClone(workflow.nodes);
				workflow.connections = structuredClone(workflow.connections);
				await this.runAfterCreateHook(workflow, user);
			}
			this.eventService.emit('workflow-created', {
				user,
				workflow,
				publicApi,
				projectId,
				projectType: project.type,
				source: 'import',
				draftIndexed,
				...loginOf(ctx),
			});
		}
		return workflows;
	}

	/**
	 * Checks again that the allowed credential ids of this workflow are absent. The batch read
	 * them once, before the first write. An id that a credential has now leaves the allowance, so
	 * it gets the same resolution and access check as every other credential reference.
	 *
	 * @param absentIds the ids that an earlier call for this workflow found absent.
	 * @returns the ids that this create found absent.
	 */
	private async refreshMissingCredentialIds(
		workflow: WorkflowEntity,
		batchContext: WorkflowCreateBatchContext,
		absentIds: ReadonlySet<string> = new Set(),
	): Promise<ReadonlySet<string>> {
		const { missingCredentialIds } = batchContext;
		if (missingCredentialIds.size === 0) return absentIds;

		const { ids } = this.enterpriseWorkflowService.collectCredentialReferences(workflow);
		const candidateIds = [...ids].filter(
			(id) => missingCredentialIds.has(id) && !absentIds.has(id),
		);
		if (candidateIds.length === 0) return absentIds;

		const stillMissingIds = new Set(
			await this.enterpriseWorkflowService.findMissingCredentialIds(candidateIds),
		);
		const existingIds = candidateIds.filter((id) => !stillMissingIds.has(id));
		for (const id of existingIds) {
			missingCredentialIds.delete(id);
			batchContext.allowedCredentialIds.delete(id);
			// An unchecked id gets the access check of this create.
			batchContext.checkedCredentialIds.delete(id);
		}
		// The cache holds these references as authored. Clear it so that they resolve again.
		if (existingIds.length > 0) batchContext.credentialResolutionCache.clear();

		return new Set([...absentIds, ...stillMissingIds]);
	}

	private async findParentFolderInProjectOrFail(
		parentFolderId: string,
		projectId: string,
		em?: EntityManager,
	): Promise<Folder> {
		try {
			return await this.folderService.findFolderInProjectOrFail(
				parentFolderId,
				projectId,
				'workflow',
				em,
			);
		} catch {
			throw new NotFoundError(`Could not find the folder: ${parentFolderId}`);
		}
	}

	private async readActiveRedactionFloor(): Promise<RedactionFloor> {
		if (!this.licenseState.isDataRedactionLicensed()) return 'off';
		return await this.instanceRedactionEnforcementService.get();
	}

	private async readAutoExposeNewWorkflows(): Promise<boolean> {
		try {
			return await this.mcpSettingsService.getAutoExposeNewWorkflows();
		} catch (error) {
			this.logger.warn('Failed to resolve auto-expose setting for new workflow', {
				cause: getErrorMessage(error),
			});
			return false;
		}
	}

	private async resolveRedactionPolicyOnCreate(
		newWorkflow: WorkflowEntity,
		user: User,
		effectiveProjectId: string,
		context: WorkflowSettingsContext,
		floor: RedactionFloor,
	): Promise<void> {
		// No license — the field is meaningless, drop any incoming value.
		if (!this.licenseState.isDataRedactionLicensed()) {
			dropRedactionPolicy(newWorkflow);
			return;
		}

		const incomingPolicy = newWorkflow.settings?.redactionPolicy;
		const hasIncoming = incomingPolicy !== undefined && incomingPolicy !== 'none';

		// Nothing to validate, nothing to clamp — skip the scope check entirely.
		if (!hasIncoming && floor === 'off') return;

		const canUpdateRedaction =
			'ctx' in context
				? (await this.projectService.getProjectWithScope(
						user,
						effectiveProjectId,
						['workflow:enableRedaction'],
						context.ctx,
					)) !== null
				: await userHasScopes(
						user,
						['workflow:enableRedaction'],
						false,
						{ projectId: effectiveProjectId },
						context.transactionManager,
					);

		// User can't update the policy, drop any incoming value.
		if (!canUpdateRedaction && hasIncoming) {
			dropRedactionPolicy(newWorkflow);
		}

		if (floor === 'off' || !canUpdateRedaction) return;

		const current = newWorkflow.settings?.redactionPolicy;
		if (current !== undefined && policyMeetsFloor(current, floor)) return;

		const seed = policyForFloor(floor);
		if (seed === undefined) return;

		newWorkflow.settings = { ...(newWorkflow.settings ?? {}), redactionPolicy: seed };
	}

	private async resolveMcpExposureOnCreate(
		newWorkflow: WorkflowEntity,
		context: WorkflowSettingsContext,
	): Promise<void> {
		if (newWorkflow.settings?.availableInMCP !== undefined) return;

		if (context.autoExposeNewWorkflows !== undefined) {
			if (!context.autoExposeNewWorkflows) return;
			newWorkflow.settings = { ...(newWorkflow.settings ?? {}), availableInMCP: true };
			return;
		}

		try {
			// Read through the create transaction's connection: a settings read on a
			// separate pool connection would deadlock small pools (the transaction
			// holds one, the read waits for another that never frees).
			if (!(await this.mcpSettingsService.getAutoExposeNewWorkflows(context.transactionManager)))
				return;
		} catch (error) {
			this.logger.warn('Failed to resolve auto-expose setting for new workflow', {
				cause: getErrorMessage(error),
			});
			return;
		}

		newWorkflow.settings = { ...(newWorkflow.settings ?? {}), availableInMCP: true };
	}
}
