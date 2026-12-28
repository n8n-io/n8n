import type { ImportedSkillSummary } from '@n8n/api-types';
import { TransactionRunner, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';

import {
	SkillAccessService,
	SkillService,
	SkillRuntimeService,
	SkillsGate,
} from '@/modules/skills';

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
}
