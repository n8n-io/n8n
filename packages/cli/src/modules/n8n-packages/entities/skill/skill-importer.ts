import type { ImportedSkillSummary } from '@n8n/api-types';
import { TransactionRunner, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';
import { createHash } from 'node:crypto';

import {
	isSameSkillTarget,
	SkillAccessService,
	SkillService,
	SkillRuntimeService,
	SkillsGate,
	type LatestSkill,
	type SkillTarget,
} from '@n8n/backend-module-skills';

import type { SkillSelectionPlan } from './skill-import.types';

@Service()
export class SkillImporter {
	constructor(
		private readonly skillService: SkillService,
		private readonly skillAccess: SkillAccessService,
		private readonly transactionRunner: TransactionRunner,
		private readonly skillRuntime: SkillRuntimeService,
		private readonly skillsGate: SkillsGate,
	) {}

	async planRemovals(
		user: User,
		deletedSkillIds: string[],
		options: { allowedProjectIds?: Set<string> } = {},
	): Promise<SkillSelectionPlan> {
		const plan: SkillSelectionPlan = { removals: [], outcomes: [], issues: [] };
		const ids = [...new Set(deletedSkillIds)];
		if (ids.length === 0) return plan;
		if (!this.skillsGate.isEnabled) {
			plan.issues = ids.map((skillId) => ({
				type: 'skill-conflict',
				skillId,
				message: 'Skills are unavailable on this instance.',
			}));
			return plan;
		}
		const existing = await this.skillService.findLatest(ids);
		const issue = (skillId: string, message: string) =>
			plan.issues.push({ type: 'skill-conflict', skillId, message });
		for (const id of ids) {
			const row = existing.get(id);
			try {
				await this.skillAccess.requireAccess(user, id, 'delete');
				if (!row) throw new NotFoundError('Skill not found');
				if (
					row.target.projectId !== null &&
					options.allowedProjectIds &&
					!options.allowedProjectIds.has(row.target.projectId)
				) {
					issue(id, 'The Skill is outside the selected destination projects.');
					continue;
				}
				await this.skillService.assertCanDelete(id);
				if (await this.skillService.isSourceManaged(id)) {
					issue(id, 'The destination Skill is managed by a source.');
					continue;
				}
			} catch (error) {
				// A retry can name an already removed Skill. Hidden Skills have the same result.
				if (error instanceof NotFoundError) continue;
				if (!(error instanceof ConflictError || error instanceof ForbiddenError)) throw error;
				issue(id, error.message);
				continue;
			}
			plan.removals.push(row);
			plan.outcomes.push({
				sourceSkillId: id,
				localId: id,
				name: row.skill.name,
				projectId: row.target.projectId,
				status: 'deleted',
				followingAgentCount: 0,
			});
		}
		return plan;
	}

	async applyRemovals(user: User, plan: SkillSelectionPlan): Promise<ImportedSkillSummary[]> {
		if (plan.issues.length)
			throw new UserError('Resolve the Skill conflicts before applying the plan.');
		if (plan.removals.length === 0) return [];
		if (!this.skillsGate.isEnabled) throw new UserError('Skills are unavailable on this instance.');
		for (const row of plan.removals) await this.skillAccess.requireAccess(user, row.id, 'delete');
		await this.transactionRunner.run({}, async (ctx) => {
			await this.skillRuntime.lockForEdit(
				plan.removals.map(({ id }) => id),
				ctx,
			);
			for (const row of plan.removals) {
				if (await this.skillService.isSourceManaged(row.id, ctx)) {
					throw new ConflictError('The destination Skill is now managed by a source.');
				}
				await this.skillService.deleteChecked(row, ctx);
			}
		});
		return plan.outcomes.filter(({ status }) => status === 'deleted');
	}

	/** Match snapshot dependencies with one lookup for source and prior-copy identities. */
	async destinationSkills<T extends { id: string }>(
		selections: Array<{ skill: T; target: SkillTarget }>,
	) {
		if (!selections.length) return [];
		const ids = [
			...new Set(selections.flatMap(({ skill, target }) => [skill.id, copyIdOf(skill.id, target)])),
		];
		const existing = await this.skillService.findLatest(ids);
		return selections.map(({ skill, target }) =>
			resolveDestinationSkill(
				skill,
				target,
				existing.get(skill.id),
				existing.get(copyIdOf(skill.id, target)),
			),
		);
	}
}

/**
 * The ID of the copy of a skill in a target scope. The ID is the same for each import of
 * the skill into the scope, so a second import finds the copy of the first import.
 */
function copyIdOf(sourceSkillId: string, target: SkillTarget): string {
	const hash = createHash('sha256').update(JSON.stringify([sourceSkillId, target.projectId]));
	return `skill_${hash.digest('hex').slice(0, 16)}`;
}

function resolveDestinationSkill<T extends { id: string }>(
	packaged: T,
	target: SkillTarget,
	row: LatestSkill | undefined,
	copy: LatestSkill | undefined,
): { skill: T; row: LatestSkill | undefined } | undefined {
	if (row && isSameSkillTarget(row.target, target)) return { skill: packaged, row };
	const id = copyIdOf(packaged.id, target);
	if (copy && isSameSkillTarget(copy.target, target))
		return { skill: { ...packaged, id }, row: copy };
	if (!row) return { skill: packaged, row: undefined };
	if (copy) return undefined;
	return { skill: { ...packaged, id }, row: undefined };
}
