import {
	isGeneratedWorkflowId,
	isValidSourceWorkflowId,
	type CustomFieldValuesInput,
	type RedactionFloor,
} from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { EventService, CredentialsFinderService, loginOf } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import type { EntityManager, User, Project, Folder, OperationContext } from '@n8n/db';
import {
	ProjectRepository,
	SharedWorkflow,
	SharedWorkflowRepository,
	TagRepository,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { Scope } from '@n8n/permissions';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { PROJECT_ROOT } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { BadRequestError, ForbiddenError, InternalServerError, NotFoundError } from '@n8n/errors';
import { WorkflowValidationError } from '@/errors/response-errors/workflow-validation.error';
import { UninspectableSubworkflowSourceError } from '@/errors/uninspectable-subworkflow-source.error';
import type { WorkflowActionSource } from '@/events/maps/relay.event-map';
import { ExternalHooks, toWorkflowLifecycleHookActor } from '@/external-hooks';
import { validateEntity } from '@/generic-helpers';
import { McpSettingsService } from '@/modules/mcp/mcp.settings.service';
import { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import { policyForFloor, policyMeetsFloor } from '@/modules/redaction/redaction-policy';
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
import { dropRedactionPolicy } from './utils';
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

		const uniqueFolderIds = [...new Set(parentFolderIds)].filter((id) => id !== PROJECT_ROOT);
		const folders = await this.folderService.getFoldersByIds(uniqueFolderIds);
		const parentFolders = new Map(
			folders
				.filter((folder) => folder.homeProject.id === projectId)
				.map((folder) => [folder.id, folder]),
		);
		const missingFolderId = uniqueFolderIds.find((id) => !parentFolders.has(id));
		if (missingFolderId) {
			throw new NotFoundError(`Could not find the folder: ${missingFolderId}`);
		}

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
		const allowedCredentialIds = new Set([
			...validatedCredentialIds,
			...accessibleCredentialIds,
			...missingCredentialIds,
		]);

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

	async createWorkflow(
		user: User,
		newWorkflow: WorkflowEntity,
		options: {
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
		} = {},
		ctx: OperationContext = {},
	): Promise<WorkflowEntity> {
		const {
			tagIds,
			parentFolderId,
			projectId,
			sourceWorkflowId,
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

		let project: Project | null =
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

		const savedWorkflow = await this.workflowRepository.runInTransaction(
			{ policyCleared: cleared },
			async (transactionManager, trxCtx) => {
				project = await this.projectService.getProjectWithScope(
					user,
					effectiveProjectId,
					['workflow:create'],
					trxCtx,
				);

				if (project === null) {
					const message = "You don't have the permissions to save the workflow in this project.";
					if (publicApi) {
						throw new ForbiddenError(message);
					}
					throw new BadRequestError(message);
				}

				await this.resolveRedactionPolicyOnCreate(
					newWorkflow,
					user,
					effectiveProjectId,
					transactionManager,
					floor,
				);

				await this.resolveMcpExposureOnCreate(
					newWorkflow,
					transactionManager,
					batchContext?.autoExposeNewWorkflows,
				);

				newWorkflow.settings = this.workflowEngineDefaults.applyTo(newWorkflow.settings);

				if (parentFolderId && parentFolderId !== PROJECT_ROOT) {
					newWorkflow.parentFolder = await this.findParentFolderInProjectOrFail(
						parentFolderId,
						project.id,
						transactionManager,
					);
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

				return await this.workflowFinderService.findWorkflowForUser(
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

		await this.externalHooks.run('workflow.afterCreate', [
			savedWorkflow,
			this.workflowHookContextService,
			toWorkflowLifecycleHookActor(user),
		]);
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
		transactionManager: EntityManager,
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

		const canUpdateRedaction = await userHasScopes(
			user,
			['workflow:enableRedaction'],
			false,
			{ projectId: effectiveProjectId },
			transactionManager,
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
		transactionManager: EntityManager,
		autoExposeNewWorkflows?: boolean,
	): Promise<void> {
		if (newWorkflow.settings?.availableInMCP !== undefined) return;

		if (autoExposeNewWorkflows !== undefined) {
			if (!autoExposeNewWorkflows) return;
			newWorkflow.settings = { ...(newWorkflow.settings ?? {}), availableInMCP: true };
			return;
		}

		try {
			// Read through the create transaction's connection: a settings read on a
			// separate pool connection would deadlock small pools (the transaction
			// holds one, the read waits for another that never frees).
			if (!(await this.mcpSettingsService.getAutoExposeNewWorkflows(transactionManager))) return;
		} catch (error) {
			this.logger.warn('Failed to resolve auto-expose setting for new workflow', {
				cause: getErrorMessage(error),
			});
			return;
		}

		newWorkflow.settings = { ...(newWorkflow.settings ?? {}), availableInMCP: true };
	}
}
