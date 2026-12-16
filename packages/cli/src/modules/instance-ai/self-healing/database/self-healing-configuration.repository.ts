import type { SelfHealingConfigurationDto, SaveSelfHealingConfigurationDto } from '@n8n/api-types';
import {
	BaseRepository,
	isUniqueConstraintError,
	parseDbTime,
	Person,
	Project,
	ProjectRelation,
	SharedWorkflow,
	SharedWorkflowRepository,
	TransactionRunner,
	User,
	WorkflowEntity,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS } from '@n8n/permissions';
import { DataSource, In, type ObjectLiteral, type SelectQueryBuilder } from '@n8n/typeorm';
import groupBy from 'lodash/groupBy';
import keyBy from 'lodash/keyBy';

import { SelfHealingConfiguration } from './self-healing-configuration.entity';
import { SelfHealingConfigurationReviewer } from './self-healing-configuration-reviewer.entity';
import { SelfHealingConfigurationWorkflow } from './self-healing-configuration-workflow.entity';
import { SelfHealingInvestigation } from './self-healing-investigation.entity';
import type { SelfHealingInboxAccess } from './self-healing-result.repository';

type ReviewerRoles = {
	projectRoleSlugs: string[];
	globalRoleSlugs: string[];
	workflowRoleSlugs: string[];
};

// Edit-access conditions for member queries that alias the user as `user` and left-join
// the project relation as `projectMember`. Implicit members have no relation, so only
// their global role grants access. Each returns null when no role grants access.

function editRoleCondition({ projectRoleSlugs, globalRoleSlugs }: ReviewerRoles) {
	const conditions = [
		...(projectRoleSlugs.length ? ['projectMember.role IN (:...projectRoleSlugs)'] : []),
		...(globalRoleSlugs.length ? ['user.role IN (:...globalRoleSlugs)'] : []),
	];
	return conditions.length ? `(${conditions.join(' OR ')})` : null;
}

/** Match the workflow finder: a member can also edit a project workflow through a share. */
function sharedWorkflowEditQuery<T extends ObjectLiteral>(
	query: SelectQueryBuilder<T>,
	{ projectRoleSlugs, workflowRoleSlugs }: ReviewerRoles,
) {
	if (projectRoleSlugs.length === 0 || workflowRoleSlugs.length === 0) return null;

	return query
		.subQuery()
		.select('1')
		.from(ProjectRelation, 'shareMember')
		.innerJoin(SharedWorkflow, 'share', 'share.projectId = shareMember.projectId')
		.innerJoin(SharedWorkflow, 'owner', 'owner.workflowId = share.workflowId')
		.where('shareMember.userId = projectMember.userId')
		.andWhere('shareMember.role IN (:...projectRoleSlugs)', { projectRoleSlugs })
		.andWhere('share.role IN (:...workflowRoleSlugs)', { workflowRoleSlugs })
		.andWhere('owner.projectId = :projectId')
		.andWhere('owner.role = :ownerRole', { ownerRole: 'workflow:owner' });
}

/**
 * Match current project members. Instance owners and admins are implicit members of team
 * projects, as Project settings shows. Personal projects have no implicit members.
 */
function projectMemberCondition<T extends ObjectLiteral>(
	query: SelectQueryBuilder<T>,
	projectIdExpression: string,
	userIdExpression: string,
) {
	const explicit = query
		.createQueryBuilder()
		.select('explicitMember.userId', 'member_id')
		.from(ProjectRelation, 'explicitMember')
		.where(`explicitMember.projectId = ${projectIdExpression}`);
	const implicit = query
		.createQueryBuilder()
		.select('implicitMember.id', 'member_id')
		.from(User, 'implicitMember')
		.innerJoin(Project, 'implicitProject', `implicitProject.id = ${projectIdExpression}`)
		.where('implicitProject.type = :teamProjectType', { teamProjectType: 'team' })
		.andWhere('implicitMember.role IN (:...implicitMemberRoles)', {
			implicitMemberRoles: IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS,
		});
	query.setParameters(implicit.getParameters());
	// One EXISTS over both sources lets PostgreSQL start from the members, not from every user.
	return `EXISTS (SELECT 1 FROM (${explicit.getQuery()} UNION ALL ${implicit.getQuery()}) members WHERE members.member_id = ${userIdExpression})`;
}

/**
 * Keep only rows where the user is a person, a current member of the configuration's
 * project and a reviewer, either listed or included with all project members. Only a
 * person can review a fix. Workflow access is checked separately.
 */
export function whereReviewer<T extends ObjectLiteral>(
	query: SelectQueryBuilder<T>,
	configurationAlias: string,
	userIdExpression: string,
	projectIdExpression = `${configurationAlias}.projectId`,
) {
	// A query on `Person` filters on `kind`. The filter value is a parameter of the subquery.
	const person = query
		.createQueryBuilder()
		.select('1')
		.from(Person, 'reviewerPerson')
		.where(`reviewerPerson.id = ${userIdExpression}`);
	query.setParameters(person.getParameters());
	const member = projectMemberCondition(query, projectIdExpression, userIdExpression);
	const explicit = query
		.subQuery()
		.select('1')
		.from(SelfHealingConfigurationReviewer, 'explicitReviewer')
		.where(`explicitReviewer.configurationId = ${configurationAlias}.id`)
		.andWhere(`explicitReviewer.userId = ${userIdExpression}`)
		.getQuery();
	return query.andWhere(
		`(EXISTS (${person.getQuery()}) AND ${member} AND (${configurationAlias}.includeAllProjectMembers = :includeAllProjectMembers OR EXISTS ${explicit}))`,
		{ includeAllProjectMembers: true },
	);
}

/**
 * Keep only configurations that cover the workflow. Explicit selections take precedence
 * over all-workflow coverage, even when paused. Callers check workflow ownership.
 */
function whereCoversWorkflow<T extends ObjectLiteral>(
	query: SelectQueryBuilder<T>,
	configurationAlias: string,
	workflowIdExpression: string,
) {
	const selectedHere = query
		.subQuery()
		.select('1')
		.from(SelfHealingConfigurationWorkflow, 'ownSelection')
		.where(`ownSelection.configurationId = ${configurationAlias}.id`)
		.andWhere(`ownSelection.workflowId = ${workflowIdExpression}`)
		.getQuery();
	const selectedInProject = query
		.subQuery()
		.select('1')
		.from(SelfHealingConfigurationWorkflow, 'projectSelection')
		.where(`projectSelection.projectId = ${configurationAlias}.projectId`)
		.andWhere(`projectSelection.workflowId = ${workflowIdExpression}`)
		.getQuery();
	return query.andWhere(
		`(EXISTS ${selectedHere} OR (${configurationAlias}.scope = :allScope AND NOT EXISTS ${selectedInProject}))`,
		{ allScope: 'all' },
	);
}

@Service()
export class SelfHealingConfigurationRepository extends BaseRepository<SelfHealingConfiguration> {
	constructor(
		dataSource: DataSource,
		tx: TransactionRunner,
		private readonly sharedWorkflows: SharedWorkflowRepository,
	) {
		super(SelfHealingConfiguration, dataSource.manager, tx);
	}

	async findForUpdate(id: number, projectId: string, ctx: OperationContext) {
		const manager = this.managerFor(ctx);
		return await manager.findOne(SelfHealingConfiguration, {
			where: { id, projectId },
			lock:
				manager.connection.options.type === 'postgres' && ctx.trx
					? { mode: 'for_no_key_update' }
					: undefined,
		});
	}

	async list(projectId: string, id?: number): Promise<SelfHealingConfigurationDto[]> {
		const configurations = await this.find({
			where: { projectId, ...(id === undefined ? {} : { id }) },
			order: { id: 'ASC' },
		});
		if (configurations.length === 0) return [];

		const configurationIds = configurations.map((configuration) => configuration.id);
		const configurationId = In(configurationIds);
		const [workflows, reviewers, activity] = await Promise.all([
			this.manager.findBy(SelfHealingConfigurationWorkflow, { configurationId }),
			this.manager.findBy(SelfHealingConfigurationReviewer, { configurationId }),
			this.createQueryBuilder('configuration')
				.select('configuration.id', 'configurationId')
				.addSelect(
					(query) =>
						query
							.select('investigation.createdAt')
							.from(SelfHealingInvestigation, 'investigation')
							.where('investigation.configurationId = configuration.id')
							.orderBy('investigation.createdAt', 'DESC')
							.limit(1),
					'lastActivity',
				)
				.where('configuration.id IN (:...ids)', { ids: configurationIds })
				.getRawMany<{ configurationId: number; lastActivity: Date | string | null }>(),
		]);

		const workflowsByConfiguration = groupBy(workflows, 'configurationId');
		const reviewersByConfiguration = groupBy(reviewers, 'configurationId');
		const activityByConfiguration = keyBy(activity, 'configurationId');

		return configurations.map((configuration) => {
			const lastActivity = activityByConfiguration[configuration.id]?.lastActivity;
			return {
				id: configuration.id,
				projectId,
				scope: configuration.scope,
				enabled: configuration.enabled,
				includeAllProjectMembers: configuration.includeAllProjectMembers,
				includeSubWorkflows: configuration.includeSubWorkflows,
				enabledById: configuration.enabledById,
				workflowIds: (workflowsByConfiguration[configuration.id] ?? []).map(
					(row) => row.workflowId,
				),
				reviewerIds: (reviewersByConfiguration[configuration.id] ?? []).map((row) => row.userId),
				lastActivity: lastActivity ? parseDbTime(lastActivity).toISOString() : null,
			};
		});
	}

	async findForWorkflow(projectId: string, workflowId: string, ctx: OperationContext = {}) {
		const query = this.managerFor(ctx)
			.createQueryBuilder(SelfHealingConfiguration, 'configuration')
			.where('configuration.projectId = :projectId', { projectId })
			.setParameter('workflowId', workflowId);
		return await whereCoversWorkflow(query, 'configuration', ':workflowId').getOne();
	}

	/** Covering configuration per non-archived workflow (at most one per workflow). */
	async findCoveringByWorkflowIds(
		workflowIds: string[],
	): Promise<
		Array<{ workflowId: string; projectId: string; configurationId: number; enabled: boolean }>
	> {
		if (workflowIds.length === 0) return [];

		const rows = await this.coveredWorkflowsQuery()
			.select('workflow.id', 'workflowId')
			.addSelect('owner.projectId', 'projectId')
			.addSelect('configuration.id', 'configurationId')
			.addSelect('configuration.enabled', 'enabled')
			.andWhere('workflow.id IN (:...workflowIds)', { workflowIds })
			.getRawMany<{
				workflowId: string;
				projectId: string;
				configurationId: number;
				enabled: boolean | number;
			}>();

		return rows.map((row) => ({ ...row, enabled: Boolean(row.enabled) }));
	}

	/** Non-archived workflows joined to the configuration of their owner project that covers them. */
	private coveredWorkflowsQuery() {
		const query = this.manager
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.innerJoin(SharedWorkflow, 'owner', 'owner.workflowId = workflow.id AND owner.role = :role', {
				role: 'workflow:owner',
			})
			.innerJoin(
				SelfHealingConfiguration,
				'configuration',
				'configuration.projectId = owner.projectId',
			)
			.where('workflow.isArchived = :archived', { archived: false });
		return whereCoversWorkflow(query, 'configuration', 'workflow.id');
	}

	async hasConfiguration(projectId: string) {
		return await this.existsBy({ projectId });
	}

	/** Count the workflows that an enabled configuration covers. */
	private async countWatchedWorkflows() {
		// One configuration covers a workflow, so no workflow is counted twice.
		return await this.coveredWorkflowsQuery()
			.andWhere('configuration.enabled = :enabled', { enabled: true })
			.getCount();
	}

	/** Current adoption counts for the daily telemetry snapshot. */
	async getAdoptionCounts() {
		const configurations = await this.find({
			select: { projectId: true, scope: true, enabled: true, includeSubWorkflows: true },
		});
		const enabled = configurations.filter((configuration) => configuration.enabled);
		const watchedWorkflowCount = enabled.length > 0 ? await this.countWatchedWorkflows() : 0;
		return {
			configurationCount: configurations.length,
			enabledProjectCount: new Set(enabled.map(({ projectId }) => projectId)).size,
			allScopeCount: enabled.filter(({ scope }) => scope === 'all').length,
			selectedScopeCount: enabled.filter(({ scope }) => scope === 'selected').length,
			includeSubWorkflowsCount: enabled.filter(({ includeSubWorkflows }) => includeSubWorkflows)
				.length,
			watchedWorkflowCount,
		};
	}

	async listProjectWorkflows(projectId: string, workflowIds?: string[]) {
		if (workflowIds?.length === 0) return [];

		const query = this.manager
			.createQueryBuilder(WorkflowEntity, 'workflow')
			.innerJoin(SharedWorkflow, 'owner', 'owner.workflowId = workflow.id AND owner.role = :role', {
				role: 'workflow:owner',
			})
			.where('owner.projectId = :projectId', { projectId })
			.andWhere('workflow.isArchived = :archived', { archived: false })
			.select(['workflow.id', 'workflow.name'])
			.orderBy('workflow.name', 'ASC');
		if (workflowIds) {
			query.andWhere('workflow.id IN (:...workflowIds)', { workflowIds });
		}
		return await query.getMany();
	}

	async saveConfiguration(configuration: SelfHealingConfiguration, ctx: OperationContext) {
		try {
			return await this.managerFor(ctx).save(configuration);
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				throw new ConflictError('This project already has an all-workflows configuration.');
			}

			throw error;
		}
	}

	async findProjectMembersWithEditAccess(
		projectId: string,
		roles: ReviewerRoles,
		userIds?: string[],
	) {
		if (userIds?.length === 0) return [];

		// Reviewers are chosen by name and review in their inbox, so they are people.
		const query = this.manager
			.createQueryBuilder(Person, 'user')
			.leftJoin(
				ProjectRelation,
				'projectMember',
				'projectMember.userId = user.id AND projectMember.projectId = :projectId',
				{ projectId },
			)
			.select(['user.id', 'user.email', 'user.firstName', 'user.lastName'])
			.where('user.disabled = :disabled', { disabled: false });
		query.andWhere(projectMemberCondition(query, ':projectId', 'user.id'));
		const sharedWorkflowEdit = sharedWorkflowEditQuery(query, roles);
		const editAccess = [
			editRoleCondition(roles),
			sharedWorkflowEdit && `EXISTS ${sharedWorkflowEdit.getQuery()}`,
		].filter(Boolean);
		if (editAccess.length === 0) return [];

		query.andWhere(`(${editAccess.join(' OR ')})`, roles);
		if (userIds) {
			query.andWhere('user.id IN (:...userIds)', { userIds });
		}
		return await query.getMany();
	}

	private reviewerMembers(
		configuration: Pick<SelfHealingConfiguration, 'id' | 'projectId'>,
		ctx: OperationContext,
	) {
		const query = this.managerFor(ctx)
			.createQueryBuilder(Person, 'user')
			.innerJoin(SelfHealingConfiguration, 'configuration', 'configuration.id = :configurationId', {
				configurationId: configuration.id,
			})
			.leftJoin(
				ProjectRelation,
				'projectMember',
				'projectMember.userId = user.id AND projectMember.projectId = :projectId',
				{ projectId: configuration.projectId },
			)
			.where('user.disabled = :disabled', { disabled: false });
		// A bound project keeps the member lookup independent of the user count on PostgreSQL.
		return whereReviewer(query, 'configuration', 'user.id', ':projectId');
	}

	async hasReviewerWithEditRole(
		configuration: SelfHealingConfiguration,
		roles: ReviewerRoles,
		ctx: OperationContext,
	) {
		const editRole = editRoleCondition(roles);
		if (!editRole) return false;

		return await this.reviewerMembers(configuration, ctx).andWhere(editRole, roles).getExists();
	}

	/** Call after selections are saved. */
	async hasReviewerWithSharedWorkflowAccess(
		configuration: SelfHealingConfiguration,
		roles: ReviewerRoles,
		ctx: OperationContext,
	) {
		const query = this.reviewerMembers(configuration, ctx);
		const sharedWorkflowEdit = sharedWorkflowEditQuery(query, roles);
		if (!sharedWorkflowEdit) return false;

		const covered = whereCoversWorkflow(sharedWorkflowEdit, 'configuration', 'share.workflowId');
		return await query.andWhere(`EXISTS ${covered.getQuery()}`).getExists();
	}

	/** Call with workflows of the configuration's project. */
	async hasReviewerWhoCanEditAll(
		configuration: Pick<SelfHealingConfiguration, 'id' | 'projectId'>,
		roles: ReviewerRoles,
		workflowIds: string[],
		ctx: OperationContext,
	) {
		const query = this.reviewerMembers(configuration, ctx);
		const shares = workflowIds.map((workflowId, index) =>
			sharedWorkflowEditQuery(query, roles)?.andWhere(
				`share.workflowId = :sharedWorkflow${index}`,
				{
					[`sharedWorkflow${index}`]: workflowId,
				},
			),
		);
		const editAccess = [
			editRoleCondition(roles),
			shares.every(Boolean) && shares.map((share) => `EXISTS ${share?.getQuery()}`).join(' AND '),
		].filter(Boolean);
		if (editAccess.length === 0) return false;

		return await query.andWhere(`(${editAccess.join(' OR ')})`, roles).getExists();
	}

	async replaceSelections(
		configuration: SelfHealingConfiguration,
		input: Pick<SaveSelfHealingConfigurationDto, 'workflowIds' | 'reviewerIds'>,
		ctx: OperationContext,
	) {
		const manager = this.managerFor(ctx);
		const configurationId = configuration.id;
		await manager.delete(SelfHealingConfigurationWorkflow, { configurationId });
		await manager.delete(SelfHealingConfigurationReviewer, { configurationId });

		try {
			if (input.workflowIds.length) {
				await manager.insert(
					SelfHealingConfigurationWorkflow,
					[...new Set(input.workflowIds)].map((workflowId) => ({
						configurationId,
						projectId: configuration.projectId,
						workflowId,
					})),
				);
			}
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				throw new ConflictError('A selected workflow already belongs to another configuration.');
			}

			throw error;
		}

		if (input.reviewerIds.length) {
			await manager.insert(
				SelfHealingConfigurationReviewer,
				[...new Set(input.reviewerIds)].map((userId) => ({ configurationId, userId })),
			);
		}
	}

	async removeWorkflowSelections(workflowIds: string[]) {
		if (workflowIds.length === 0) return;

		const owners = this.manager
			.createQueryBuilder(SharedWorkflow, 'owner')
			.select(['owner.workflowId', 'owner.projectId'])
			.where('owner.role = :role', { role: 'workflow:owner' })
			.andWhere('owner.workflowId IN (:...workflowIds)', { workflowIds });

		// A destination selection can be saved after ownership changes but before cleanup.
		await this.manager
			.createQueryBuilder()
			.delete()
			.from(SelfHealingConfigurationWorkflow)
			.where('workflowId IN (:...workflowIds)')
			.andWhere(`("workflowId", "projectId") NOT IN (${owners.getQuery()})`)
			.setParameters(owners.getParameters())
			.execute();
	}

	async deleteConfiguration(id: number, ctx: OperationContext) {
		await this.managerFor(ctx).delete(SelfHealingConfiguration, { id });
	}

	/**
	 * Tells whether a configuration can send a result to the user. The user must be a
	 * reviewer and must have edit access to a workflow that the configuration covers.
	 */
	async canReceiveResults({ user, ...roles }: SelfHealingInboxAccess) {
		const accessible = this.sharedWorkflows.buildSharedWorkflowIdsSubquery(user, roles);
		const query = this.manager
			.createQueryBuilder(SelfHealingConfiguration, 'configuration')
			.innerJoin(
				SharedWorkflow,
				'owner',
				'owner.projectId = configuration.projectId AND owner.role = :ownerRole',
				{ ownerRole: 'workflow:owner' },
			)
			.where(`owner.workflowId IN (${accessible.getQuery()})`)
			.setParameters(accessible.getParameters())
			.setParameter('reviewerId', user.id);
		whereCoversWorkflow(query, 'configuration', 'owner.workflowId');
		return await whereReviewer(query, 'configuration', ':reviewerId').getExists();
	}

	async isReviewer(configurationId: number, userId: string, ctx: OperationContext) {
		const query = this.managerFor(ctx)
			.createQueryBuilder(SelfHealingConfiguration, 'configuration')
			.where('configuration.id = :configurationId', { configurationId })
			.setParameter('reviewerId', userId);
		return await whereReviewer(query, 'configuration', ':reviewerId').getExists();
	}
}
