import type { ImportedSkillSummary } from '@n8n/api-types';
import { TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, UnexpectedError } from '@n8n/errors';

import { AgentsService } from '@/modules/agents/agents.service';
import { SkillService } from '@n8n/backend-module-skills';

import { throwWithSkillResults } from './import-blocked.error';
import type { ImportPlan } from './import-orchestrator';
import type { ResolvedAgentSkills } from '../entities/agent/agent-import.types';
import { AgentImporter } from '../entities/agent/agent-importer';
import { SkillImporter } from '../entities/skill/skill-importer';
import type {
	AppliedSkillSelection,
	SkillSelectionPlan,
} from '../entities/skill/skill-import.types';
import {
	SkillSnapshotPlanner,
	type SkillSnapshotPlan,
	type SnapshotSkillSelection,
} from '../entities/skill/skill-snapshot-plan';
import type { ImportRequest } from '../n8n-packages.types';
import type { PackageManifest } from '../spec/manifest.schema';
import type { SerializedVersionedSkill } from '../spec/serialized/skill-snapshot.schema';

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
		skills: SerializedVersionedSkill[],
		selected: Array<{ skill: SerializedVersionedSkill; projectId: string | null }>,
		deletedIds: string[],
		plans: ImportPlan[],
		options: { pendingProjectIds?: Set<string>; allowedProjectIds: Set<string> },
	): Promise<SkillSelectionPlan> {
		const { pendingProjectIds } = options;
		const plan = await this.importer.planRemovals(request.user, deletedIds, options);
		plan.snapshotDependenciesOnly = selected.length === 0 && deletedIds.length === 0;
		const selections = new Map<
			string,
			Omit<SnapshotSkillSelection, 'localId'> & { dependency: boolean }
		>();
		const add = (
			skill: SerializedVersionedSkill,
			projectId: string | null,
			dependency: boolean,
		) => {
			if (!dependency && !skill.currentVersionId)
				throw new BadRequestError('A selected Skill requires a current snapshot.');
			const target = { projectId: skill.scope === 'instance' ? null : projectId };
			const key = JSON.stringify([skill.id, target.projectId]);
			// A direct selection keeps its identity when an Agent also uses it.
			if (!selections.has(key)) selections.set(key, { skill, target, dependency });
		};
		for (const { skill, projectId } of selected) add(skill, projectId, false);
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
					add(skill, projectId, true);
				}
			}
		}
		const dependencies = [...selections.values()].filter(({ dependency }) => dependency);
		const destinations = await this.importer.destinationSkills(dependencies);
		const matches = new Map(
			dependencies.map((selection, index) => [selection, destinations[index]]),
		);
		const resolved: SnapshotSkillSelection[] = [];
		for (const selection of selections.values()) {
			const { skill, target, dependency } = selection;
			const destination = dependency ? matches.get(selection) : { skill };
			if (!destination) {
				plan.issues.push({
					type: 'skill-conflict',
					skillId: skill.id,
					message: 'The destination Skill identity belongs to another scope.',
				});
				continue;
			}
			if (deletedIds.includes(destination.skill.id)) {
				plan.issues.push({
					type: 'skill-conflict',
					skillId: skill.id,
					message: dependency
						? 'An imported Agent requires this Skill.'
						: 'A Skill cannot be imported and removed in the same request.',
				});
				continue;
			}
			resolved.push({ skill, target, localId: destination.skill.id });
		}
		// Resolve identity conflicts before checking content and Agent bindings.
		if (plan.issues.length) return plan;
		plan.snapshots = await this.planner.plan(request.user, {
			skills: resolved,
			agents,
			conflictPolicy: request.conflictPolicy,
			pendingProjectIds,
		});
		for (const { sourceSkillId, input, preview, status } of plan.snapshots.items) {
			plan.outcomes.push({
				sourceSkillId,
				localId: input.skillId,
				name: preview.name,
				projectId: input.target.projectId,
				status,
				followingAgentCount: preview.followingAgentIds.length,
			});
		}
		plan.issues.push(...plan.snapshots.issues);
		return plan;
	}

	async apply(
		request: Pick<ImportRequest, 'user'>,
		plan: SkillSnapshotPlan,
		scopes: ImportPlan[],
	): Promise<AppliedSkillSelection> {
		for (const { input, agentPlan } of scopes) {
			if (agentPlan) await this.agentImporter.assertCanApply(input.context, agentPlan);
		}
		const results = new Map<string, SkillSnapshotImportResult>();
		const applied = await this.transactions.run({}, async (ctx) => {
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
			const changedSkills = new Set<string>();
			for (const {
				sourceSkillId,
				input,
				preview,
				status,
				availability,
				previousContentHash,
			} of plan.items) {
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
				// After the snapshot write, so that a new Skill exists.
				if (availability?.availableToAssistant !== undefined) {
					await this.skills.setAssistantAvailability(
						input.skillId,
						availability.availableToAssistant,
						input.target,
						ctx,
					);
				}
				if (availability?.availableToMCP !== undefined) {
					await this.skills.setMcpAvailability(
						input.skillId,
						availability.availableToMCP,
						input.target,
						ctx,
					);
				}
				if (
					previousContentHash &&
					input.current !== 'keep' &&
					result.mappings.get(input.current.originVersionId)?.contentHash !== previousContentHash
				) {
					changedSkills.add(input.skillId);
				}
				results.set(input.skillId, result);
				committed.push({
					sourceSkillId,
					localId: input.skillId,
					name: preview.name,
					projectId: input.target.projectId,
					status,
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
			const agentSkillRefs = new Map<string, ResolvedAgentSkills>();
			for (const agent of plan.agents) {
				agentSkillRefs.set(agent.id, {
					followedSkillChanged: agent.bindings.some(({ id, pin }) => !pin && changedSkills.has(id)),
					refs: agent.bindings.map(({ id, pin }) => {
						if (!pin) return { type: 'skill', id };
						const versionId = results.get(id)?.mappings.get(pin.originVersionId)?.versionId;
						if (!versionId)
							throw new UnexpectedError('The imported Skill snapshot has no mapping.');
						return { type: 'skill', id, versionId };
					}),
				});
			}
			return { outcomes: committed, agentSkillRefs };
		});
		try {
			const following = [
				...new Set([...results.values()].flatMap(({ followingAgentIds }) => followingAgentIds)),
			];
			if (following.length) await this.skills.refreshFollowingAgents(following);
		} catch (error) {
			throwWithSkillResults(error, applied.outcomes);
		}
		return applied;
	}
}
