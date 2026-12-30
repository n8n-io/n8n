import type { AgentActor } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { SkillRuntimeService } from '@n8n/backend-module-skills';

import type { AgentSkillRefs } from './json-config/agent-document';

type SkillVersionChangedProps = InferTelemetryProps<
	typeof TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED
>;

export type AgentSkillVersionChangeOrigin = SkillVersionChangedProps['origin'];
export type AgentSkillVersionChangeAction = SkillVersionChangedProps['action'];
export type AgentSkillVersionSelection = SkillVersionChangedProps['selection'];
export type AgentSkillVersionPreviousSelection = SkillVersionChangedProps['previous_selection'];

export interface AgentDraftSkillPinState {
	draft_skill_count: number;
	draft_pinned_skill_count: number;
	draft_outdated_pinned_skill_count: number;
}

export interface RawSkillVersionTransition {
	skillId: string;
	action: AgentSkillVersionChangeAction;
	previousSelection: AgentSkillVersionPreviousSelection;
	selection: AgentSkillVersionSelection;
	previousVersionId?: string;
	nextVersionId?: string;
}

export interface RecordAgentSkillVersionChangesParams {
	agentId: string;
	projectId: string;
	userId: string;
	surface: AgentActor;
	origin: AgentSkillVersionChangeOrigin;
	previousSkillRefs: AgentSkillRefs;
	nextSkillRefs: AgentSkillRefs;
}

/**
 * Deduplicates skill refs by skill id using the same rule as
 * `AgentSkillRepository.replaceDependencies`: an unpinned ref wins over a
 * pinned ref for the same skill.
 */
function deduplicateSkillRefs(refs: AgentSkillRefs): Array<{ id: string; versionId?: string }> {
	if (!refs?.length) return [];
	const order: string[] = [];
	const versionById = new Map<string, string | undefined>();
	for (const ref of refs) {
		if (!versionById.has(ref.id)) {
			order.push(ref.id);
			versionById.set(ref.id, ref.versionId);
			continue;
		}
		if (versionById.get(ref.id) === undefined) continue;
		versionById.set(ref.id, ref.versionId);
	}
	return order.map((id) => {
		const versionId = versionById.get(id);
		return versionId !== undefined ? { id, versionId } : { id };
	});
}

type RuntimeVersionResolver = Awaited<ReturnType<SkillRuntimeService['runtimeVersions']>>;

function unpinnedDraftSkillPinState(skillCount: number): AgentDraftSkillPinState {
	return {
		draft_skill_count: skillCount,
		draft_pinned_skill_count: 0,
		draft_outdated_pinned_skill_count: 0,
	};
}

function computeDraftSkillPinState(
	refs: Array<{ id: string; versionId?: string }>,
	versionOf: RuntimeVersionResolver,
): AgentDraftSkillPinState {
	let pinnedCount = 0;
	let outdatedPinnedCount = 0;
	for (const ref of refs) {
		const runtime = versionOf(ref);
		if (!runtime?.pinned) continue;
		pinnedCount++;
		if (runtime.version < runtime.latest) outdatedPinnedCount++;
	}
	return {
		draft_skill_count: refs.length,
		draft_pinned_skill_count: pinnedCount,
		draft_outdated_pinned_skill_count: outdatedPinnedCount,
	};
}

function collectRefsToResolve(
	nextRefs: Array<{ id: string; versionId?: string }>,
	transitions: RawSkillVersionTransition[],
): Array<{ id: string; versionId?: string }> {
	const seen = new Set<string>();
	const refs: Array<{ id: string; versionId?: string }> = [];
	const add = (id: string, versionId?: string) => {
		const key = `${id}\0${versionId ?? ''}`;
		if (seen.has(key)) return;
		seen.add(key);
		refs.push(versionId !== undefined ? { id, versionId } : { id });
	};
	for (const ref of nextRefs) {
		add(ref.id, ref.versionId);
	}
	for (const transition of transitions) {
		if (transition.previousSelection !== 'unattached') {
			add(transition.skillId, transition.previousVersionId);
		}
		add(transition.skillId, transition.nextVersionId);
	}
	return refs;
}

/**
 * Computes Skill version-selection transitions between two draft ref lists.
 * Unchanged refs, unpinned attaches, and detached skills produce no transition.
 */
export function diffSkillVersionChanges(
	previousSkillRefs: AgentSkillRefs,
	nextSkillRefs: AgentSkillRefs,
): RawSkillVersionTransition[] {
	const previousById = new Map(
		deduplicateSkillRefs(previousSkillRefs).map((ref) => [ref.id, ref.versionId]),
	);
	const transitions: RawSkillVersionTransition[] = [];

	for (const nextRef of deduplicateSkillRefs(nextSkillRefs)) {
		const hadPrevious = previousById.has(nextRef.id);
		const previousVersionId = previousById.get(nextRef.id);

		if (!hadPrevious) {
			if (nextRef.versionId !== undefined) {
				transitions.push({
					skillId: nextRef.id,
					action: 'pin',
					previousSelection: 'unattached',
					selection: 'pinned',
					nextVersionId: nextRef.versionId,
				});
			}
			continue;
		}

		if (previousVersionId === nextRef.versionId) continue;

		if (previousVersionId === undefined && nextRef.versionId !== undefined) {
			transitions.push({
				skillId: nextRef.id,
				action: 'pin',
				previousSelection: 'latest',
				selection: 'pinned',
				nextVersionId: nextRef.versionId,
			});
			continue;
		}

		if (previousVersionId !== undefined && nextRef.versionId !== undefined) {
			transitions.push({
				skillId: nextRef.id,
				action: 'change_pin',
				previousSelection: 'pinned',
				selection: 'pinned',
				previousVersionId,
				nextVersionId: nextRef.versionId,
			});
			continue;
		}

		transitions.push({
			skillId: nextRef.id,
			action: 'use_latest',
			previousSelection: 'pinned',
			selection: 'latest',
			previousVersionId,
		});
	}

	return transitions;
}

/**
 * Emits Skill version-selection telemetry after draft writes commit and
 * collects aggregate draft Skill pin counts for Agent lifecycle events.
 * Best-effort: telemetry failures are logged and never fail a committed write.
 */
@Service()
export class AgentSkillVersionTelemetryService {
	constructor(
		private readonly telemetry: TelemetryProxy,
		private readonly skillRuntime: SkillRuntimeService,
		private readonly logger: Logger,
	) {}

	async collectDraftSkillPinState(
		skillRefs: AgentSkillRefs,
	): Promise<AgentDraftSkillPinState | undefined> {
		const refs = deduplicateSkillRefs(skillRefs);
		if (!refs.some((ref) => ref.versionId !== undefined)) {
			return unpinnedDraftSkillPinState(refs.length);
		}

		try {
			const versionOf = await this.skillRuntime.runtimeVersions(refs, {});
			return computeDraftSkillPinState(refs, versionOf);
		} catch (error) {
			this.logger.warn('Could not resolve draft skill pin state for telemetry', {
				error: ensureError(error).message,
			});
			return undefined;
		}
	}

	/**
	 * Emits `Agent skill version changed` events for all version-selection
	 * transitions and returns the aggregate draft pin state for `nextSkillRefs`
	 * using a single `runtimeVersions` lookup.
	 */
	async recordVersionChanges(
		params: RecordAgentSkillVersionChangesParams,
	): Promise<AgentDraftSkillPinState | undefined> {
		const nextRefs = deduplicateSkillRefs(params.nextSkillRefs);
		const hasPinnedNext = nextRefs.some((ref) => ref.versionId !== undefined);
		const transitions = diffSkillVersionChanges(params.previousSkillRefs, params.nextSkillRefs);

		if (!hasPinnedNext && transitions.length === 0) {
			return unpinnedDraftSkillPinState(nextRefs.length);
		}

		const refsToResolve = collectRefsToResolve(hasPinnedNext ? nextRefs : [], transitions);

		try {
			const versionOf = await this.skillRuntime.runtimeVersions(refsToResolve, {});

			for (const transition of transitions) {
				const nextRuntime = versionOf({
					id: transition.skillId,
					versionId: transition.nextVersionId,
				});
				if (!nextRuntime) continue;
				if (transition.selection === 'pinned' && !nextRuntime.pinned) continue;

				const previousRuntime =
					transition.previousSelection === 'unattached'
						? undefined
						: versionOf({ id: transition.skillId, versionId: transition.previousVersionId });

				this.telemetry.track(TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED, {
					agent_id: params.agentId,
					project_id: params.projectId,
					user_id: params.userId,
					skill_id: transition.skillId,
					action: transition.action,
					origin: params.origin,
					surface: params.surface,
					previous_selection: transition.previousSelection,
					selection: transition.selection,
					...(previousRuntime !== undefined ? { previous_version: previousRuntime.version } : {}),
					selected_version: nextRuntime.version,
					latest_version: nextRuntime.latest,
					is_older_than_latest:
						transition.selection === 'pinned' && nextRuntime.version < nextRuntime.latest,
				});
			}

			return hasPinnedNext
				? computeDraftSkillPinState(nextRefs, versionOf)
				: unpinnedDraftSkillPinState(nextRefs.length);
		} catch (error) {
			this.logger.warn('Could not send agent skill version telemetry', {
				agentId: params.agentId,
				error: ensureError(error).message,
			});
			return hasPinnedNext ? undefined : unpinnedDraftSkillPinState(nextRefs.length);
		}
	}
}
