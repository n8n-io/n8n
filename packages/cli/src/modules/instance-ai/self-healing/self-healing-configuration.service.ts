import {
	SELF_HEALING_FLAG,
	type SaveSelfHealingConfigurationDto,
	type SelfHealingConfigurationOptions,
	type SelfHealingStatusDto,
	type UpdateSelfHealingConfigurationDto,
} from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { PostHogClient, RoleService, type RoleLoader, TelemetryProxy } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import {
	ProjectRelationRepository,
	ProjectRepository,
	RoleRepository,
	SharedWorkflowRepository,
	TransactionRunner,
	UserRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { PROJECT_OWNER_ROLE_SLUG, type Scope } from '@n8n/permissions';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';

import { License } from '@/license';
import { userHasScopes } from '@/permissions.ee/check-access';
import { ProjectService } from '@/services/project.service.ee';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { afterCommit, runInTransaction } from '../after-commit';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';
import { SELF_HEALING_AGENT_ID } from './self-healing-run';
import { SelfHealingConfiguration } from './database/self-healing-configuration.entity';
import { SelfHealingConfigurationRepository } from './database/self-healing-configuration.repository';
import type { SelfHealingInvestigation } from './database/self-healing-investigation.entity';
import { SelfHealingInvestigationRepository } from './database/self-healing-investigation.repository';

export const REVIEWER_SCOPES: Scope[] = ['workflow:read', 'workflow:update'];
const ACTOR_SCOPES: Scope[] = ['workflow:read', 'workflow:update', 'execution:read'];

type ConfigurationChange = InferTelemetryProps<
	typeof TELEMETRY_EVENT.SELF_HEALING.INSTANCE_CHANGED_SELF_HEALING_CONFIGURATION
>;

const NO_ELIGIBLE_REVIEWER =
	'No reviewer can edit these workflows. Add a reviewer who can edit them, or give a reviewer edit access.';
const ASSISTANT_DISABLED = "The n8n Assistant is disabled, so self-healing can't run.";
const ASSISTANT_SETUP_INCOMPLETE = "The n8n Assistant isn't set up, so self-healing can't run.";

@Service()
export class SelfHealingConfigurationService {
	constructor(
		private readonly configurations: SelfHealingConfigurationRepository,
		private readonly workflows: WorkflowFinderService,
		private readonly ownership: SharedWorkflowRepository,
		private readonly projectRelations: ProjectRelationRepository,
		private readonly projects: ProjectRepository,
		private readonly projectService: ProjectService,
		private readonly users: UserRepository,
		private readonly roles: RoleService,
		private readonly roleRepository: RoleRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly investigations: SelfHealingInvestigationRepository,
		private readonly logger: Logger,
		private readonly telemetry: TelemetryProxy,
		private readonly globalConfig: GlobalConfig,
		private readonly postHogClient: PostHogClient,
		private readonly license: License,
		private readonly instanceAiSettings: InstanceAiSettingsService,
		private readonly modules: ModuleRegistry,
	) {}

	/** Check feature access for both new work and saved results. */
	async isEnabled(): Promise<boolean> {
		if (!this.globalConfig.instanceAi.workflowSuggestionsEnabled) return false;
		// Do not read the setup from the database for every failed execution.
		if (!this.instanceAiSettings.isInstanceAiEnabled()) return false;
		if (this.globalConfig.deployment.type !== 'cloud') {
			// Self-healing is not available on self-hosted Enterprise yet.
			// Other self-hosted instances have no PostHog flag and use the env setting only.
			return !this.license.isEnterprisePlan();
		}

		// Every Cloud plan requires both the env setting and the PostHog instance flag.
		// No answer from PostHog means off.
		return (await this.postHogClient.getFeatureFlagForInstance(SELF_HEALING_FLAG)) === true;
	}

	/** Only new runs need the registered provider. Saved configurations can outlive it. */
	async canStartInvestigation(): Promise<boolean> {
		if (!this.modules.isActive('agents')) return false;
		const { SystemAgentRegistrationService } = await import(
			'@/modules/agents/system-agents/system-agent-registration.service.js'
		);
		if (!Container.get(SystemAgentRegistrationService).isRegistered(SELF_HEALING_AGENT_ID))
			return false;
		return await this.hasAssistantSetup();
	}

	async hasAssistantSetup(): Promise<boolean> {
		return await this.instanceAiSettings.isSetupCompleted();
	}

	private async requireAssistantReady(): Promise<void> {
		if (!this.instanceAiSettings.isInstanceAiEnabled()) {
			throw new BadRequestError(ASSISTANT_DISABLED);
		}
		if (!(await this.hasAssistantSetup())) {
			throw new BadRequestError(ASSISTANT_SETUP_INCOMPLETE);
		}
	}

	private trackChange(
		configuration: SelfHealingConfiguration,
		change: ConfigurationChange['change'],
		details: {
			actorId?: string;
			reason?: ConfigurationChange['reason'];
			selections?: Pick<UpdateSelfHealingConfigurationDto, 'workflowIds' | 'reviewerIds'>;
		} = {},
	) {
		const { reason = null, selections } = details;
		// A system pause is attributed to the user who enabled the configuration.
		const userId = details.actorId ?? configuration.enabledById;
		this.telemetry.track(TELEMETRY_EVENT.SELF_HEALING.INSTANCE_CHANGED_SELF_HEALING_CONFIGURATION, {
			configuration_id: configuration.id,
			project_id: configuration.projectId,
			change,
			reason,
			...(userId ? { user_id: userId } : {}),
			enabled: configuration.enabled,
			enabled_by_id: configuration.enabledById,
			scope: configuration.scope,
			include_sub_workflows: configuration.includeSubWorkflows,
			include_all_project_members: configuration.includeAllProjectMembers,
			reviewer_count: selections ? new Set(selections.reviewerIds).size : null,
			selected_workflow_count: selections ? new Set(selections.workflowIds).size : null,
		});
	}

	async afterWorkflowsTransferred(workflowIds: string[]): Promise<void> {
		await this.configurations.removeWorkflowSelections(workflowIds);
	}

	async canConfigure(user: User, projectId: string) {
		return (await this.canConfigureProjects(user, [projectId])).has(projectId);
	}

	/** Personal projects: only the owner. Other projects: `project:update` globally or by role. */
	async canConfigureProjects(user: User, projectIds: string[]): Promise<Set<string>> {
		const uniqueIds = [...new Set(projectIds)];
		if (uniqueIds.length === 0) return new Set();

		const projects = await this.projects.findTypesByIds(uniqueIds);
		const personalIds = projects.filter((p) => p.type === 'personal').map((p) => p.id);
		const otherIds = projects.filter((p) => p.type !== 'personal').map((p) => p.id);

		const [ownRelations, updatable] = await Promise.all([
			personalIds.length > 0
				? this.projectRelations.findByUserAndProjects(user.id, personalIds)
				: Promise.resolve([]),
			otherIds.length > 0
				? this.projectService.getProjectIdsWithScope(user, ['project:update'], otherIds)
				: Promise.resolve([]),
		]);

		return new Set([
			...ownRelations
				.filter((r) => r.role.slug === PROJECT_OWNER_ROLE_SLUG)
				.map((r) => r.projectId),
			...updatable,
		]);
	}

	async getStatus(user: User): Promise<SelfHealingStatusDto> {
		const [projectRoles, workflowRoles, personalProject, enabled] = await Promise.all([
			this.roles.rolesWithScope('project', REVIEWER_SCOPES),
			this.roles.rolesWithScope('workflow', REVIEWER_SCOPES),
			this.projects.getPersonalProjectForUser(user.id),
			this.isEnabled(),
		]);
		// The same access rule as the result Inbox, so the status agrees with the list.
		const isReviewer = await this.configurations.canReceiveResults({
			user,
			globalScopes: REVIEWER_SCOPES,
			projectRoles,
			workflowRoles,
		});
		// An editor from before the `enabled` field offers setup when it gets a project ID.
		const setupProjectId = enabled ? (personalProject?.id ?? null) : null;
		return { enabled, isReviewer, setupProjectId };
	}

	async list(projectId: string) {
		return await this.configurations.list(projectId);
	}

	async get(projectId: string, id: number) {
		const [configuration] = await this.configurations.list(projectId, id);
		if (!configuration) throw new NotFoundError('Self-healing configuration not found.');
		return configuration;
	}

	async getConfigurationChoices(projectId: string): Promise<SelfHealingConfigurationOptions> {
		const [project, workflows, reviewers] = await Promise.all([
			this.projects.findOneBy({ id: projectId }),
			this.configurations.listProjectWorkflows(projectId),
			this.findEligibleReviewers(projectId),
		]);
		if (!project) throw new NotFoundError('Project not found.');

		return {
			project: { name: project.name, icon: project.icon },
			workflows: workflows.map(({ id, name }) => ({ id, name })),
			reviewers: reviewers.map(({ id, email, firstName, lastName }) => ({
				id,
				email,
				firstName,
				lastName,
			})),
		};
	}

	async save(
		user: User,
		projectId: string,
		input: SaveSelfHealingConfigurationDto | UpdateSelfHealingConfigurationDto,
		id?: number,
	) {
		if (id === undefined) {
			await this.requireAssistantReady();
		}
		await this.validateSelections(projectId, input);

		let canEnable = false;
		if (id === undefined && 'enabled' in input && input.enabled) {
			canEnable = await this.canEnable(user, projectId);
		}

		const savedId = await runInTransaction(this.transactionRunner, {}, async (ctx) => {
			let configuration: SelfHealingConfiguration;
			if (id === undefined) {
				configuration = new SelfHealingConfiguration();
				configuration.projectId = projectId;
				configuration.enabled = false;
				configuration.enabledById = null;
				this.changeEnabled(configuration, 'enabled' in input && input.enabled, user, canEnable);
			} else {
				configuration = await this.requireConfiguration(id, projectId, ctx);
			}

			configuration.scope = input.scope;
			configuration.includeAllProjectMembers = input.includeAllProjectMembers;
			configuration.includeSubWorkflows = input.includeSubWorkflows;

			await this.configurations.saveConfiguration(configuration, ctx);
			await this.configurations.replaceSelections(configuration, input, ctx);
			if (!(await this.hasEligibleReviewer(configuration, ctx))) {
				throw new BadRequestError(NO_ELIGIBLE_REVIEWER);
			}
			afterCommit(ctx, () =>
				this.trackChange(configuration, id === undefined ? 'created' : 'updated', {
					actorId: user.id,
					selections: input,
				}),
			);
			return configuration.id;
		});

		return await this.get(projectId, savedId);
	}

	async setEnabled(user: User, projectId: string, id: number, enabled: boolean) {
		let canEnable = false;
		if (enabled) {
			await this.requireAssistantReady();
			canEnable = await this.canEnable(user, projectId);
		}

		const toCancel = await runInTransaction(this.transactionRunner, {}, async (ctx) => {
			const configuration = await this.requireConfiguration(id, projectId, ctx);
			if (enabled && !(await this.hasEligibleReviewer(configuration, ctx))) {
				throw new BadRequestError(NO_ELIGIBLE_REVIEWER);
			}
			const changed = configuration.enabled !== enabled;
			this.changeEnabled(configuration, enabled, user, canEnable);
			await this.configurations.saveConfiguration(configuration, ctx);
			if (changed) {
				afterCommit(ctx, () =>
					this.trackChange(configuration, enabled ? 'enabled' : 'disabled', {
						actorId: user.id,
					}),
				);
			}
			return enabled ? [] : await this.investigations.getUnfinishedForConfiguration(id, ctx);
		});
		await this.cancelInvestigations(toCancel);

		return await this.get(projectId, id);
	}

	private async validateSelections(projectId: string, input: UpdateSelfHealingConfigurationDto) {
		if (input.scope === 'selected' && input.workflowIds.length === 0) {
			throw new BadRequestError('Select at least one workflow.');
		}
		if (input.scope === 'all' && input.workflowIds.length > 0) {
			throw new BadRequestError(
				'An all-workflows configuration cannot include explicit selections.',
			);
		}

		if (input.scope === 'selected') {
			const workflows = await this.configurations.listProjectWorkflows(
				projectId,
				input.workflowIds,
			);
			const projectWorkflowIds = new Set(workflows.map(({ id }) => id));
			if (input.workflowIds.some((id) => !projectWorkflowIds.has(id))) {
				throw new BadRequestError('Select workflows from this project.');
			}
		}

		if (input.reviewerIds.length === 0) {
			if (!input.includeAllProjectMembers) {
				throw new BadRequestError('Select at least one reviewer.');
			}
			// The project group is checked against saved selections in save().
			return;
		}

		const reviewers = await this.findEligibleReviewers(projectId, input.reviewerIds);
		const eligibleReviewerIds = new Set(reviewers.map(({ id }) => id));
		if (input.reviewerIds.some((id) => !eligibleReviewerIds.has(id))) {
			throw new BadRequestError(
				'Select reviewers who are project members with workflow edit access.',
			);
		}
	}

	private async reviewerRoles(ctx: OperationContext = {}) {
		let roles: ReturnType<RoleLoader> | undefined;
		const loadRoles = async () => await (roles ??= this.roleRepository.findAll(ctx));
		const [projectRoleSlugs, globalRoleSlugs, workflowRoleSlugs] = await Promise.all([
			this.roles.rolesWithScope('project', REVIEWER_SCOPES, loadRoles),
			this.roles.rolesWithScope('global', REVIEWER_SCOPES, loadRoles),
			this.roles.rolesWithScope('workflow', REVIEWER_SCOPES, loadRoles),
		]);
		return { projectRoleSlugs, globalRoleSlugs, workflowRoleSlugs };
	}

	private async findEligibleReviewers(projectId: string, userIds?: string[]) {
		const roles = await this.reviewerRoles();
		return await this.configurations.findProjectMembersWithEditAccess(projectId, roles, userIds);
	}

	private async hasEligibleReviewer(
		configuration: SelfHealingConfiguration,
		ctx: OperationContext,
	) {
		const roles = await this.reviewerRoles(ctx);
		if (await this.configurations.hasReviewerWithEditRole(configuration, roles, ctx)) return true;
		return await this.configurations.hasReviewerWithSharedWorkflowAccess(configuration, roles, ctx);
	}

	async hasReviewerWhoCanEditAll(
		configuration: Pick<SelfHealingConfiguration, 'id' | 'projectId'>,
		workflowIds: string[],
	) {
		const roles = await this.reviewerRoles();
		return await this.configurations.hasReviewerWhoCanEditAll(
			configuration,
			roles,
			workflowIds,
			{},
		);
	}

	async canActOn(user: User, workflowId: string) {
		return (await this.workflows.findWorkflowHeadForUser(workflowId, user, ACTOR_SCOPES)) !== null;
	}

	private async canEnable(user: User, projectId: string) {
		return await userHasScopes(user, ACTOR_SCOPES, false, { projectId });
	}

	private changeEnabled(
		configuration: SelfHealingConfiguration,
		enabled: boolean,
		user: User,
		canEnable: boolean,
	) {
		if (enabled && !configuration.enabled) {
			if (!canEnable) {
				throw new ForbiddenError(
					'Workflow edit and execution read access are required to enable self-healing.',
				);
			}
			configuration.enabledById = user.id;
		}
		configuration.enabled = enabled;
	}

	async remove(user: User, projectId: string, id: number) {
		const toCancel = await runInTransaction(this.transactionRunner, {}, async (ctx) => {
			const configuration = await this.requireConfiguration(id, projectId, ctx);
			const unfinished = await this.investigations.getUnfinishedForConfiguration(id, ctx);
			await this.configurations.deleteConfiguration(id, ctx);
			afterCommit(ctx, () => this.trackChange(configuration, 'deleted', { actorId: user.id }));
			return unfinished;
		});
		await this.cancelInvestigations(toCancel);
	}

	/** Request cancellation only after the configuration transaction commits. */
	private async cancelInvestigations(toCancel: SelfHealingInvestigation[]) {
		for (const investigation of toCancel) {
			try {
				// Selection cleanup and saved reviews do not need the Agents runtime.
				const { SelfHealingInvestigationService } = await import(
					'./self-healing-investigation.service.js'
				);
				await Container.get(SelfHealingInvestigationService).cancel(investigation);
			} catch (error) {
				this.logger.warn('Could not cancel a self-healing investigation.', {
					threadId: investigation.threadId,
					error,
				});
			}
		}
	}

	private async requireConfiguration(id: number, projectId: string, ctx: OperationContext) {
		const configuration = await this.configurations.findForUpdate(id, projectId, ctx);
		if (!configuration) throw new NotFoundError('Self-healing configuration not found.');
		return configuration;
	}

	async recheckAccess(id: number, projectId: string, workflowId: string) {
		await runInTransaction(this.transactionRunner, {}, async (ctx) => {
			const configuration = await this.configurations.findForUpdate(id, projectId, ctx);
			if (!configuration?.enabled) return;
			const covering = await this.configurations.findForWorkflow(projectId, workflowId, ctx);
			if (covering?.id !== id) return;
			await this.resolveActorOrPause(configuration, workflowId, ctx);
		});
	}

	/** Resolve the actor or pause after access loss. Call under the configuration lock. */
	async resolveActorOrPause(
		configuration: SelfHealingConfiguration,
		workflowId: string,
		ctx: OperationContext,
	) {
		if (!configuration.enabled) return null;

		if (!(await this.hasEligibleReviewer(configuration, ctx))) {
			configuration.enabled = false;
			await this.configurations.saveConfiguration(configuration, ctx);
			afterCommit(ctx, () =>
				this.trackChange(configuration, 'auto_paused', { reason: 'no_eligible_reviewer' }),
			);
			return null;
		}

		if (configuration.enabledById) {
			const user = await this.users.findByIdWithRole(configuration.enabledById, ctx);
			if (user && !user.disabled) {
				const workflow = await this.workflows.findWorkflowForUser(workflowId, user, ACTOR_SCOPES, {
					ctx,
				});
				const { projectId } = configuration;
				const manager = this.projects.managerFor(ctx);
				if (
					workflow &&
					(await userHasScopes(user, ['project:read'], false, { projectId }, manager))
				) {
					return user;
				}
			}
		}

		// A workflow transfer does not revoke access to the original project.
		const owner = await this.ownership.getWorkflowOwningProject(workflowId, ctx);
		if (owner?.id !== configuration.projectId) return null;

		configuration.enabled = false;
		await this.configurations.saveConfiguration(configuration, ctx);
		afterCommit(ctx, () =>
			this.trackChange(configuration, 'auto_paused', { reason: 'enabling_user_lost_access' }),
		);
		return null;
	}
}
