import type { ImportedSkillSummary } from '@n8n/api-types';
import { TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, UnexpectedError } from '@n8n/errors';

import { AgentsService } from '@/modules/agents/agents.service';
import { SkillService } from '@/modules/skills';

import { SkillImportFailedError } from './import-blocked.error';
import type { ImportPlan } from './import-orchestrator';
import { AgentImporter } from '../entities/agent/agent-importer';
import { SkillImporter } from '../entities/skill/skill-importer';
import type { SkillSelectionPlan } from '../entities/skill/skill-import.types';
import {
	SkillSnapshotPlanner,
	type SkillSnapshotPlan,
	type SnapshotSkillSelection,
} from '../entities/skill/skill-snapshot-plan';
import type { ImportRequest } from '../n8n-packages.types';
import type { PackageManifest } from '../spec/manifest.schema';
import type { PackageSkill } from '../spec/serialized/skill.schema';

type SkillSnapshotImportResult = Awaited<ReturnType<SkillService['importSnapshots']>>;

/** Shares snapshot planning and committed results across archive and project imports. */
@Service()
export class PackageSkillSnapshots {
	constructor(
		private readonly skills: SkillService,
		private readonly importer: SkillImporter,
		private readonly planner: SkillSnapshotPlanner,
		private readonly transactions: TransactionRunner,
		private readonly agents: AgentsService,
		private readonly agentImporter: AgentImporter,
	) {}

	async plan(
		request: ImportRequest,
		manifest: PackageManifest,
		skills: PackageSkill[],
		selected: Array<{ skill: PackageSkill; projectId: string | null }>,
		deletedIds: string[],
		plans: ImportPlan[],
		options: { pendingProjectIds?: Set<string>; destinationProjectId?: string },
	): Promise<SkillSelectionPlan> {
		const { pendingProjectIds } = options;
		const plan = await this.importer.planSelected(
			request.user,
			[],
			deletedIds,
			request.conflictPolicy,
			{
				pendingProjectIds,
				allowedProjectIds: new Set(
					request.selection?.selectedProjectId
						? [request.selection.selectedProjectId]
						: (manifest.projects?.map(({ id }) => id) ??
								// Stryker disable next-line ArrayDeclaration: Without a destination project, removals can only target instance Skills.
								(options.destinationProjectId ? [options.destinationProjectId] : [])),
				),
			},
		);
		plan.snapshotDependenciesOnly = selected.length === 0 && deletedIds.length === 0;
		const selections = new Map<string, SnapshotSkillSelection>();
		const add = async (skill: PackageSkill, projectId: string | null, dependency: boolean) => {
			// Stryker disable next-line ConditionalExpression: The format-3 reader rejects legacy Skills before planning.
			if (!('snapshots' in skill))
				// Stryker disable next-line StringLiteral,CallExpression: This is a defensive check of the reader contract.
				throw new BadRequestError('Format 3 requires Skill snapshots.');
			if (!dependency && !skill.currentVersionId)
				throw new BadRequestError('A selected Skill requires a current snapshot.');
			const target = { projectId: skill.scope === 'instance' ? null : projectId };
			const key = JSON.stringify([skill.id, target.projectId]);
			// Stryker disable next-line ConditionalExpression: Repeated references replace the same Map entry; this guard avoids duplicate reads.
			if (selections.has(key)) return;
			const latest = (await this.skills.findLatest([skill.id])).get(skill.id);
			const destination = dependency
				? await this.importer.destinationSkill(skill, target, latest)
				: { skill, row: latest };
			if (!destination) {
				plan.issues.push({
					type: 'skill-conflict',
					skillId: skill.id,
					message: 'The destination Skill identity belongs to another scope.',
				});
				return;
			}
			if (deletedIds.includes(destination.skill.id)) {
				plan.issues.push({
					type: 'skill-conflict',
					skillId: skill.id,
					message: 'An imported Agent requires this Skill.',
				});
			}
			selections.set(key, { skill, localId: destination.skill.id, target });
		};
		for (const { skill, projectId } of selected) await add(skill, projectId, false);
		const agents = [];
		for (const scope of plans) {
			if (!scope.agentPlan) continue;
			for (const item of scope.agentPlan.items) {
				if (item.action === 'skip') continue;
				const projectId = scope.input.context.projectId;
				// Stryker disable next-line OptionalChaining,ArrayDeclaration: Active Agents have validated config and normalized Skill refs.
				const refs = item.config?.skills ?? [];
				agents.push({ id: item.sourceAgentId, projectId, refs, existingId: item.existing?.id });
				for (const ref of refs) {
					const skill = skills.find(({ id }) => id === ref.id);
					// Stryker disable next-line OptionalChaining: The reader validates all referenced manifest entries.
					const entry = manifest.skills?.find(({ id }) => id === ref.id);
					// Stryker disable next-line ConditionalExpression,LogicalOperator: The reader validates every Agent Skill reference.
					if (!skill || !entry)
						// Stryker disable next-line StringLiteral,CallExpression: This is a defensive check of the reader contract.
						throw new BadRequestError('An Agent references a missing Skill.');
					if (
						skill.scope === 'project' &&
						manifest.projects?.length &&
						!manifest.projects.some(
							(project) =>
								project.id === projectId && entry.target.startsWith(`${project.target}/skills/`),
						)
					)
						throw new BadRequestError('An Agent references a Skill in another package project.');
					await add(skill, projectId, true);
				}
			}
		}
		plan.snapshots = await this.planner.plan(request.user, {
			skills: [...selections.values()],
			agents,
			conflictPolicy: request.conflictPolicy,
			pendingProjectIds,
		});
		plan.issues.push(...plan.snapshots.issues);
		return plan;
	}

	async apply(
		request: ImportRequest,
		plan: SkillSnapshotPlan,
		scopes: ImportPlan[],
	): Promise<ImportedSkillSummary[]> {
		for (const { input, agentPlan } of scopes) {
			if (agentPlan) await this.agentImporter.assertCanApply(input.context, agentPlan);
		}
		const results = new Map<string, SkillSnapshotImportResult>();
		const outcomes = await this.transactions.run({}, async (ctx) => {
			const existingAgents = scopes
				.flatMap(
					({ input, agentPlan }) =>
						agentPlan?.items.flatMap((item) =>
							item.action !== 'skip' && item.existing
								? [{ agent: item.existing, projectId: input.context.projectId }]
								: [],
						) ?? [],
				)
				.sort((a, b) => a.agent.id.localeCompare(b.agent.id));
			for (const { agent, projectId } of existingAgents) {
				await this.agents.assertImportRevision(agent.id, projectId, agent.revision, ctx);
			}
			await this.planner.recheck(request.user, plan, ctx);
			const committed: ImportedSkillSummary[] = [];
			for (const { sourceSkillId, input, preview } of plan.items) {
				const writes = preview.addedSnapshots.length > 0 || preview.preservationCopy !== null;
				let result: SkillSnapshotImportResult;
				if (writes) result = await this.skills.importSnapshots(request.user, input, ctx);
				else {
					// Stryker disable next-line ConditionalExpression: The checked planner always adds a snapshot for a new Skill.
					if (input.expectedVersionId === null)
						// Stryker disable next-line StringLiteral,CallExpression: This is a defensive check of the planner contract.
						throw new UnexpectedError('A new Skill requires a snapshot.');
					result = {
						mappings: preview.mappings,
						addedVersionIds: [],
						preservationVersionId: null,
						currentVersionId: input.expectedVersionId,
						followingAgentIds: [],
					};
				}
				results.set(input.skillId, result);
				committed.push({
					sourceSkillId,
					localId: input.skillId,
					name: preview.name,
					projectId: input.target.projectId,
					status: !writes ? 'unchanged' : input.expectedVersionId === null ? 'created' : 'updated',
					followingAgentCount: result.followingAgentIds.length,
					snapshots: {
						mappings: [...result.mappings].map(([originVersionId, mapping]) => ({
							originVersionId,
							versionId: mapping.versionId,
							version: mapping.version,
						})),
						addedVersionIds: result.addedVersionIds,
						preservationVersionId: result.preservationVersionId,
						currentVersionId: result.currentVersionId,
						copyPolicy: plan.copyPolicy,
					},
				});
			}
			return committed;
		});
		try {
			for (const scope of scopes) {
				if (!scope.agentPlan) continue;
				scope.agentPlan.snapshotBindings = true;
				for (const item of scope.agentPlan.items) {
					if (item.action === 'skip' || !item.config) continue;
					const agent = plan.agents.find(({ id }) => id === item.sourceAgentId);
					// Stryker disable next-line ConditionalExpression: Recheck validates the bindings of every active Agent before commit.
					if (!agent)
						// Stryker disable next-line StringLiteral,CallExpression: This is a defensive check of the planner contract.
						throw new ConflictError('The Agent import changed after planning.');
					item.config.skills = agent.bindings.map(({ id, pin }) => {
						if (!pin) return { type: 'skill', id };
						// Stryker disable next-line OptionalChaining: The checked plan and writer supply a mapping for each pin.
						const versionId = results.get(id)?.mappings.get(pin.originVersionId)?.versionId;
						// Stryker disable next-line ConditionalExpression: Every planned pin has a committed mapping.
						if (!versionId)
							// Stryker disable next-line StringLiteral,CallExpression: This is a defensive check of the writer contract.
							throw new UnexpectedError('The imported Skill snapshot has no mapping.');
						return { type: 'skill', id, versionId };
					});
				}
			}
			const following = [
				...new Set([...results.values()].flatMap(({ followingAgentIds }) => followingAgentIds)),
			];
			if (following.length) await this.skills.refreshFollowingAgents(following);
		} catch (error) {
			throw new SkillImportFailedError(error, outcomes);
		}
		return outcomes;
	}
}
