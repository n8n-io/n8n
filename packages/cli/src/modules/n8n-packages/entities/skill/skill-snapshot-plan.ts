import { skillNameKey, type SkillImportIssue } from '@n8n/api-types';
import type { OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';
import { isDeepStrictEqual } from 'node:util';

import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import {
	isSameSkillTarget,
	skillContentHashOf,
	SkillAccessService,
	SkillAgentNameTakenError,
	SkillRuntimeService,
	SkillService,
	SkillsGate,
	type LatestSkill,
	type SkillAvailability,
	type SkillRef,
	type SkillSnapshotImportInput,
	type SkillTarget,
} from '@n8n/backend-module-skills';

import { isAgentSkillPromotionsEnabled } from '../../agent-skill-promotions-flag';
import type { ImportConflictPolicy } from '../../n8n-packages.types';
import type { SerializedVersionedSkill } from '../../spec/serialized/skill-snapshot.schema';
import { decideImportConflictAction } from '../import-conflict-policy';

const SKILL_IMPORT_PERMISSION_MESSAGE = 'You do not have permission to import this skill.';

/** The package's scope/identity matching step supplies local IDs, including existing copies. */
export type SnapshotSkillSelection = {
	skill: SerializedVersionedSkill;
	localId: string;
	target: SkillTarget;
	/** An explicit review choice overrides the API/CLI policy. */
	current?: 'keep' | { originVersionId: string };
};

export type SnapshotPlanRequest = {
	skills: SnapshotSkillSelection[];
	agents: Array<{ id: string; projectId: string; refs: SkillRef[]; existingId?: string }>;
	conflictPolicy: ImportConflictPolicy;
	pendingProjectIds?: Set<string>;
};

type SnapshotPlanItem = {
	sourceSkillId: string;
	status: 'created' | 'updated' | 'unchanged' | 'skipped';
	input: SkillSnapshotImportInput;
	previousContentHash?: string;
	preview: Awaited<ReturnType<SkillService['previewSnapshotImport']>>;
	/** Only the switches that the import changes. */
	availability?: Partial<SkillAvailability>;
};

const AVAILABILITY_KEYS = ['availableToAssistant', 'availableToMCP'] as const;

/**
 * The switches follow the current content. A kept destination keeps its switches. Like a
 * content change, a switch change of an existing Skill needs a choice under the `fail` policy.
 */
function availabilityChanges(
	selection: SnapshotSkillSelection,
	input: SkillSnapshotImportInput,
	destination: SkillAvailability | undefined,
	conflictPolicy: ImportConflictPolicy,
): Partial<SkillAvailability> | undefined {
	if (input.current === 'keep') return undefined;
	const changes: Partial<SkillAvailability> = {};
	for (const key of AVAILABILITY_KEYS) {
		const value = selection.skill[key];
		// A new Skill starts with both switches off.
		if (value !== undefined && value !== (destination?.[key] ?? false)) changes[key] = value;
	}
	if (Object.keys(changes).length === 0) return undefined;
	if (
		destination &&
		!selection.current &&
		decideImportConflictAction(conflictPolicy, true).blocked
	) {
		throw new ConflictError('Choose which Skill availability to keep.');
	}
	return changes;
}

type PlannedBinding = {
	id: string;
	name: string;
	/** Absent for followers. New pins receive their local UUID only after persistence. */
	pin?: { originVersionId: string; versionId?: string };
};

export type SkillSnapshotPlan = {
	request: SnapshotPlanRequest;
	/** Apply Skills in this order. Name checks follow the same order. */
	items: SnapshotPlanItem[];
	agents: Array<{ id: string; bindings: PlannedBinding[]; previousRefs: SkillRef[] }>;
	issues: SkillImportIssue[];
	/** Source connections and their future updates never transfer with snapshots. */
	copyPolicy: 'independent-unsynced';
};

/** Keep preview and apply statuses consistent with the chosen content and writes. */
function snapshotImportStatus(
	skill: SerializedVersionedSkill,
	latest: LatestSkill | undefined,
	input: SkillSnapshotImportInput,
	preview: SnapshotPlanItem['preview'],
	availability: SnapshotPlanItem['availability'],
): SnapshotPlanItem['status'] {
	if (preview.addedSnapshots.length || preview.preservationCopy) {
		return latest ? 'updated' : 'created';
	}
	if (latest && availability) return 'updated';
	const sourceCurrent = skill.snapshots.find(
		({ versionId }) => versionId === skill.currentVersionId,
	);
	if (
		input.current === 'keep' &&
		sourceCurrent &&
		latest?.contentHash !== skillContentHashOf(sourceCurrent.skill, sourceCurrent.frontmatter)
	) {
		return 'skipped';
	}
	return 'unchanged';
}

/** Plans snapshot writes and Agent bindings without writing content. */
@Service()
export class SkillSnapshotPlanner {
	constructor(
		private readonly skills: SkillService,
		private readonly access: SkillAccessService,
		private readonly gate: SkillsGate,
		private readonly agentRefs: AgentSkillRefsService,
		private readonly runtime: SkillRuntimeService,
	) {}

	async plan(
		user: User,
		request: SnapshotPlanRequest,
		ctx: OperationContext = {},
	): Promise<SkillSnapshotPlan> {
		const plan: SkillSnapshotPlan = {
			request: structuredClone(request),
			items: [],
			agents: [],
			issues: [],
			copyPolicy: 'independent-unsynced',
		};
		if (!plan.request.skills.length) {
			await this.bindAgents(plan, ctx);
			return plan;
		}
		if (!this.gate.isEnabled) {
			plan.issues = plan.request.skills.map(({ skill }) => ({
				type: 'skill-conflict',
				skillId: skill.id,
				message: 'Skills are unavailable on this instance.',
			}));
			return plan;
		}
		const existing = await this.skills.findLatest(
			plan.request.skills.map(({ localId }) => localId),
			ctx,
		);
		const availabilityEnabled = isAgentSkillPromotionsEnabled();
		const carriesAvailability = plan.request.skills.some(({ skill }) =>
			AVAILABILITY_KEYS.some((key) => skill[key] !== undefined),
		);
		const destinationAvailability =
			carriesAvailability && availabilityEnabled
				? await this.skills.findAvailability([...existing.keys()], ctx)
				: new Map<string, SkillAvailability>();
		const canRead = await this.access.accessCheck(user, 'read', ctx);
		const canCreate = await this.access.accessCheck(user, 'create', ctx);
		const canUpdate = await this.access.accessCheck(user, 'update', ctx);
		const seen = new Set<string>();
		const sources = new Set<string>();
		for (const selection of plan.request.skills) {
			const { skill, localId, target } = selection;
			if (seen.has(localId))
				throw new UserError('Two package Skills map to the same destination Skill.');
			seen.add(localId);
			const sourceKey = JSON.stringify([skill.id, target.projectId]);
			if (sources.has(sourceKey))
				throw new UserError('A source Skill has multiple mappings in one scope.');
			sources.add(sourceKey);
			try {
				if (!availabilityEnabled && AVAILABILITY_KEYS.some((key) => skill[key] !== undefined)) {
					throw new UserError('This instance cannot import Skill availability.');
				}
				const latest = existing.get(localId);
				const pendingProject =
					// Stryker disable next-line ConditionalExpression: The null check narrows a Set<string> lookup.
					target.projectId !== null && plan.request.pendingProjectIds?.has(target.projectId);
				if (latest ? !canRead(latest.target) : !pendingProject && !canCreate(target))
					throw new ForbiddenError(SKILL_IMPORT_PERMISSION_MESSAGE);
				if (
					(skill.scope === 'instance') !== (target.projectId === null) ||
					(latest && !isSameSkillTarget(latest.target, target))
				) {
					throw new ConflictError('The Skill identity belongs to another scope.');
				}
				if (latest && (await this.skills.isSourceManaged(localId, ctx))) {
					throw new ConflictError(
						'The destination Skill is managed by a source. Choose an independent destination copy.',
					);
				}
				const input = this.inputFor(selection, latest, plan.request);
				const preview = await this.skills.previewSnapshotImport(input, ctx);
				const availability = availabilityChanges(
					selection,
					input,
					latest && destinationAvailability.get(localId),
					plan.request.conflictPolicy,
				);
				if (preview.addedSnapshots.length || preview.preservationCopy || availability) {
					if (latest && !canUpdate(target)) {
						throw new ForbiddenError(SKILL_IMPORT_PERMISSION_MESSAGE);
					}
					this.skills.assertWritable();
				}
				plan.items.push({
					sourceSkillId: skill.id,
					previousContentHash: latest?.contentHash,
					input,
					preview,
					...(availability ? { availability } : {}),
					status: snapshotImportStatus(skill, latest, input, preview, availability),
				});
			} catch (error) {
				this.addIssue(plan, skill.id, error);
			}
		}
		await this.checkNames(plan, existing, ctx);
		await this.bindAgents(plan, ctx);
		return plan;
	}

	/** Lock existing Skills before any write can take the name lock. Keep the apply transaction open. */
	async recheck(user: User, plan: SkillSnapshotPlan, ctx: OperationContext): Promise<void> {
		if (plan.issues.length)
			throw new ConflictError('Resolve the Skill conflicts before applying the plan.');
		await this.runtime.lockForEdit(
			plan.items.map(({ input }) => input.skillId),
			ctx,
		);
		const current = await this.plan(user, plan.request, ctx);
		if (!isDeepStrictEqual(current, plan)) {
			throw new ConflictError('The Skill import changed after planning. Review the import again.');
		}
	}

	private inputFor(
		selection: SnapshotSkillSelection,
		latest: LatestSkill | undefined,
		request: SnapshotPlanRequest,
	): SkillSnapshotImportInput {
		const { skill, localId, target } = selection;
		const required = new Set(
			request.agents
				.filter((agent) => target.projectId === null || target.projectId === agent.projectId)
				.flatMap(({ refs }) => refs)
				.filter((ref) => ref.id === skill.id)
				.map(({ versionId }) => versionId),
		);
		const sourceCurrent = skill.snapshots.find(
			({ versionId }) => versionId === skill.currentVersionId,
		);
		if (skill.currentVersionId && !sourceCurrent)
			throw new UserError('The current snapshot is missing.');
		let current = selection.current;
		if (!current) {
			const { action, blocked } = decideImportConflictAction(request.conflictPolicy, !!latest);
			if (
				latest &&
				sourceCurrent &&
				latest.contentHash !== skillContentHashOf(sourceCurrent.skill, sourceCurrent.frontmatter) &&
				blocked
			) {
				throw new ConflictError('Choose which current Skill content to keep.');
			}
			current =
				latest && (action === 'skip' || !sourceCurrent)
					? 'keep'
					: sourceCurrent && { originVersionId: sourceCurrent.versionId };
		}
		if (!current && !latest) {
			const lastRequired = skill.snapshots.findLast(({ versionId }) => required.has(versionId));
			if (lastRequired) current = { originVersionId: lastRequired.versionId };
		}
		if (!current) throw new UserError('Choose a current snapshot for this new Skill.');
		// Stryker disable next-line ConditionalExpression,StringLiteral: An undefined ID cannot select a snapshot.
		if (current !== 'keep') required.add(current.originVersionId);
		const base = {
			skillId: localId,
			target,
			snapshots: skill.snapshots
				.filter(({ versionId }) => required.has(versionId))
				.map(({ versionId, ...snapshot }) => ({ ...snapshot, originVersionId: versionId })),
		};
		if (latest) return { ...base, expectedVersionId: latest.versionId, current };
		if (current === 'keep') throw new UserError('Choose a current snapshot for this new Skill.');
		return { ...base, expectedVersionId: null, current };
	}

	private async checkNames(
		plan: SkillSnapshotPlan,
		existing: Map<string, LatestSkill>,
		ctx: OperationContext,
	) {
		const names = new Map<string, string>();
		const claimed = new Map<string, string>();
		for (const { sourceSkillId, input, preview } of plan.items) {
			try {
				const key = JSON.stringify([input.target.projectId, skillNameKey(preview.name)]);
				if (claimed.has(key))
					throw new ConflictError(`Final Skill name conflicts with Skill "${claimed.get(key)}".`);
				claimed.set(key, sourceSkillId);
				const latest = existing.get(input.skillId);
				if (latest) {
					await this.skills.assertCanRename(
						input.skillId,
						input.target,
						latest.skill.name,
						preview.name,
						ctx,
						names,
					);
				} else if (
					await this.skills.isNameTaken(preview.name, input.target, input.skillId, ctx, names)
				) {
					throw new ConflictError('Another Skill has the chosen current name in this scope.');
				}
				names.set(input.skillId, preview.name);
			} catch (error) {
				this.addIssue(plan, sourceSkillId, error);
			}
		}
	}

	private async bindAgents(plan: SkillSnapshotPlan, ctx: OperationContext) {
		for (const agent of plan.request.agents) {
			const previousRefs = agent.existingId
				? await this.agentRefs.refsForDraft({ id: agent.existingId }, ctx)
				: [];
			const previousName = await this.runtime.runtimeNames(previousRefs, ctx);
			const previous = new Map(
				previousRefs.map((ref) => {
					const name = previousName(ref);
					return [ref.id, name === undefined ? undefined : skillNameKey(name)];
				}),
			);
			const bindings: PlannedBinding[] = [];
			for (const ref of agent.refs) {
				try {
					const selection = plan.request.skills.find(
						({ skill, target }) =>
							skill.id === ref.id &&
							(target.projectId === null || target.projectId === agent.projectId),
					);
					if (!selection)
						throw new UserError('An Agent references a missing or wrong-scope Skill.');
					const item = plan.items.find(({ input }) => input.skillId === selection.localId);
					if (!item) continue;
					const versionId = ref.versionId ?? selection.skill.currentVersionId;
					const snapshot = selection.skill.snapshots.find(
						(candidate) => candidate.versionId === versionId,
					);
					if (!snapshot) throw new UserError('An Agent references a missing Skill snapshot.');
					const binding: PlannedBinding = {
						id: item.input.skillId,
						name: ref.versionId ? snapshot.skill.name : item.preview.name,
						...(ref.versionId
							? {
									pin: {
										originVersionId: ref.versionId,
										versionId: item.preview.mappings.get(ref.versionId)?.versionId,
									},
								}
							: {}),
					};
					for (const other of bindings) {
						if (
							other.id !== binding.id &&
							skillNameKey(other.name) === skillNameKey(binding.name) &&
							(previous.get(other.id) !== skillNameKey(other.name) ||
								previous.get(binding.id) !== skillNameKey(binding.name))
						) {
							throw new ConflictError(
								`Skill names conflict in Agent "${agent.id}": "${other.id}" and "${binding.id}".`,
							);
						}
					}
					bindings.push(binding);
				} catch (error) {
					this.addIssue(plan, ref.id, error);
				}
			}
			plan.agents.push({ id: agent.id, bindings, previousRefs });
		}
	}

	private addIssue(plan: SkillSnapshotPlan, skillId: string, error: unknown) {
		if (
			!(
				error instanceof UserError ||
				error instanceof ConflictError ||
				error instanceof ForbiddenError ||
				error instanceof NotFoundError
			)
		)
			throw error;
		plan.issues.push({
			type: 'skill-conflict',
			skillId,
			message:
				error instanceof SkillAgentNameTakenError
					? 'The chosen current name conflicts with another Skill used by a destination follower.'
					: error.message,
		});
	}
}
