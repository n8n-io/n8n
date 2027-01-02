import type { AgentSkill, CreateSkillDto } from '@n8n/api-types';
import { ProjectScopeService, WorkflowSharingService } from '@n8n/backend-services';
import { WorkflowRepository, type OperationContext, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError, NotFoundError, UserError } from '@n8n/errors';
import { hasGlobalScope } from '@n8n/permissions';

import type { Skill } from '../database/entities/skill.entity';
import { SkillRepository } from '../database/repositories/skill.repository';
import type { SkillTarget } from '../utils/skill-content';
import {
	addedWorkflowMentionIds,
	unreadableWorkflowMentionsMessage,
} from '../utils/skill-workflow-mentions';
import { requiredSourceScope, type SkillSourceAction } from './skill-source.policy';
import { WorkflowsInSkillsFlagGate } from './workflows-in-skills-flag-gate';

type SkillOperation = 'read' | 'update' | 'delete';

/**
 * Who may do what with a skill or a skill source. The permission comes from the scope of the
 * skill or the source: `projectSkill:*` on the project of a project skill or of a project
 * source, and the global `skill:*` for an instance skill or a Global source.
 */
@Service()
export class SkillAccessService {
	constructor(
		private readonly skillRepository: SkillRepository,
		private readonly projectScopeService: ProjectScopeService,
		private readonly workflowSharingService: WorkflowSharingService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowsInSkillsFlagGate: WorkflowsInSkillsFlagGate,
	) {}

	/** Whether the user may do `operation` on the skill. Every user may read an instance skill. */
	async canAccess(
		user: User,
		skill: Pick<Skill, 'projectId'>,
		operation: SkillOperation,
	): Promise<boolean> {
		const { projectId } = skill;
		if (projectId) {
			return await this.projectScopeService.hasScopes(user, projectId, [
				`projectSkill:${operation}`,
			]);
		}
		return this.canAccessInstanceSkill(user, operation);
	}

	/** Checks access or create permission for a list with one query for the user's projects. */
	async accessCheck(
		user: User,
		operation: SkillOperation | 'create',
		ctx: OperationContext = {},
	): Promise<(skill: Pick<Skill, 'projectId'>) => boolean> {
		const projectIds = await this.projectScopeService.getProjectIds(
			user,
			[`projectSkill:${operation}`],
			ctx,
		);
		const allowed = projectIds === null ? null : new Set(projectIds);
		return ({ projectId }) =>
			projectId
				? allowed === null || allowed.has(projectId)
				: this.canAccessInstanceSkill(user, operation);
	}

	/** The IDs of the skills that exist and that the user may read. */
	async filterReadable(user: User, skillIds: string[]): Promise<string[]> {
		if (skillIds.length === 0) return [];
		const [skills, canRead] = await Promise.all([
			this.skillRepository.findByIds(skillIds),
			this.accessCheck(user, 'read'),
		]);
		return skills.filter(canRead).map((skill) => skill.id);
	}

	/** The project of each skill that exists, `null` for an instance skill. */
	async findProjectIds(skillIds: string[]): Promise<Map<string, string | null>> {
		if (skillIds.length === 0) return new Map();
		const skills = await this.skillRepository.findByIds(skillIds);
		return new Map(skills.map((skill) => [skill.id, skill.projectId ?? null]));
	}

	/** A skill the user cannot see answers like a missing one. */
	async requireAccess(user: User, skillId: string, operation: SkillOperation): Promise<Skill> {
		const [skill] = await this.skillRepository.findByIds([skillId]);
		if (!skill || !(await this.canAccess(user, skill, 'read'))) {
			throw new NotFoundError('Skill not found');
		}
		if (operation !== 'read' && !(await this.canAccess(user, skill, operation))) {
			throw new ForbiddenError(
				operation === 'delete'
					? 'You are not allowed to delete this skill.'
					: 'You can use but not edit this skill.',
			);
		}
		return skill;
	}

	/**
	 * A move takes the skill out of its scope, as a delete does, so it needs the delete
	 * permission there. A custom role can grant update without delete.
	 */
	async assertCanMove(user: User, skillId: string): Promise<SkillTarget> {
		const [skill] = await this.skillRepository.findByIds([skillId]);
		if (!skill) throw new NotFoundError('Skill not found');
		if (!(await this.canAccess(user, skill, 'delete'))) {
			throw new ForbiddenError('You are not allowed to move this skill out of its scope.');
		}
		// Pass this to `moveTrusted` as `checkedSource`, so the move fails if the scope changed.
		return { projectId: skill.projectId };
	}

	async assertCanEdit(user: User, skillIds: string[], ctx: OperationContext = {}): Promise<void> {
		const skills = await this.skillRepository.findByIds(skillIds, ctx);
		const latest = await this.skillRepository.findLatestSaved(
			skills.map((skill) => skill.id),
			ctx,
		);
		const denied: string[] = [];
		for (const skill of skills) {
			if (!(await this.canAccess(user, skill, 'update'))) {
				denied.push(`"${latest.get(skill.id)?.version.name ?? skill.id}" (${skill.id})`);
			}
		}
		if (denied.length > 0) {
			throw new ForbiddenError(
				`You can use but not edit ${denied.join(', ')}. Ask someone who can edit ${
					denied.length > 1 ? 'these skills' : 'this skill'
				}, or detach it from this agent.`,
			);
		}
	}

	/** Where a create or a move puts the skill. The user needs the create permission there. */
	async resolveCreateTarget(
		user: User,
		payload: Pick<CreateSkillDto, 'scope' | 'projectId'>,
	): Promise<SkillTarget> {
		switch (payload.scope) {
			case 'instance':
				if (payload.projectId) throw new UserError('An instance skill has no project.');
				await this.assertCanCreate(user, { projectId: null });
				return { projectId: null };
			case 'project': {
				const { projectId } = payload;
				if (!projectId) throw new UserError('A project skill needs a project id.');
				await this.assertCanCreate(user, { projectId });
				// A global scope passes without looking at the project, so check that it exists.
				if (!(await this.skillRepository.findProjects([projectId])).has(projectId)) {
					throw new NotFoundError('Project not found');
				}
				// A personal project keeps its own skills, as a team project does.
				return { projectId };
			}
		}
	}

	/** Whether the user may do `action` on a source in this scope. `projectId` null is Global. */
	async canOnSource(
		user: User,
		source: { projectId: string | null },
		action: SkillSourceAction,
	): Promise<boolean> {
		const { projectId } = source;
		const scope = requiredSourceScope(action, projectId ? 'project' : 'global');
		if (scope === null) return true;
		return projectId
			? await this.projectScopeService.hasScopes(user, projectId, [scope])
			: hasGlobalScope(user, scope);
	}

	/**
	 * Change scope takes the source and its skills out of their scope, as a disconnect does,
	 * and puts them into another scope, as a connect does.
	 */
	async canChangeSourceScope(
		user: User,
		from: { projectId: string | null },
		to: { projectId: string | null },
	): Promise<boolean> {
		return (
			(await this.canOnSource(user, from, 'disconnect')) &&
			(await this.canOnSource(user, to, 'connect'))
		);
	}

	/**
	 * The projects whose sources the user sees, as the skills list does. Every user also sees
	 * the Global sources. A source in another project stays hidden, also from the duplicate check.
	 */
	async visibleSourceProjects(user: User): Promise<string[] | 'all'> {
		return (await this.projectScopeService.getProjectIds(user, ['projectSkill:list'])) ?? 'all';
	}

	/**
	 * Whether the user may create a skill in the project, or an instance skill when
	 * `projectId` is null.
	 */
	async canCreate(user: User, projectId: string | null): Promise<boolean> {
		if (projectId === null) return hasGlobalScope(user, 'skill:create');
		return await this.projectScopeService.hasScopes(user, projectId, ['projectSkill:create']);
	}

	/** A create needs `projectSkill:create` in the project, or the global `skill:create`. */
	async assertCanCreate(user: User, target: SkillTarget): Promise<void> {
		if (await this.canCreate(user, target.projectId)) return;
		throw new ForbiddenError(
			target.projectId === null
				? 'You are not allowed to create skills for the whole instance.'
				: 'You are not allowed to create skills for this project.',
		);
	}

	async assertCanReadMentionedWorkflows(
		user: User,
		skill: Pick<AgentSkill, 'instructions' | 'references'>,
		previous?: Pick<AgentSkill, 'instructions' | 'references'>,
	): Promise<void> {
		const addedIds = addedWorkflowMentionIds(skill, previous);
		if (addedIds.length === 0 || !(await this.workflowsInSkillsFlagGate.isEnabled())) return;
		const [workflows, scopes] = await Promise.all([
			this.workflowRepository.findByIds(addedIds, { fields: ['id'] }),
			this.workflowSharingService.getSharedWorkflowScopes(addedIds, user),
		]);
		const existing = new Set(workflows.map(({ id }) => id));
		const readable = new Set(
			scopes
				.filter(([, workflowScopes]) => workflowScopes.includes('workflow:read'))
				.map(([id]) => id),
		);
		const unreadable = addedIds.filter((id) => !existing.has(id) || !readable.has(id));
		if (unreadable.length > 0) throw new UserError(unreadableWorkflowMentionsMessage(unreadable));
	}

	private canAccessInstanceSkill(user: User, operation: SkillOperation | 'create'): boolean {
		if (operation === 'read') return true;
		return hasGlobalScope(user, `skill:${operation}`);
	}
}
