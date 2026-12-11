import { computed } from 'vue';
import { useLocalStorage } from '@vueuse/core';
import { getRecommendedSkillsTreatment } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { RECOMMENDED_SKILLS_EXPERIMENT } from '@/app/constants/experiments';
import { LOCAL_STORAGE_ADDED_RECOMMENDED_SKILLS } from '@/app/constants/localStorage';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';

import { RECOMMENDED_SKILLS, type RecommendedSkillId } from './recommendedSkills';

export type RecommendedSkillsEntryPoint =
	| 'empty_state'
	| 'create_menu'
	| 'agent_skill_modal'
	| 'mcp_server_skill_modal';

/** The IDs of the skills that the user created from each recommended skill. */
type AddedRecommendedSkills = Partial<Record<RecommendedSkillId, string[]>>;

function readAddedSkills(raw: string): AddedRecommendedSkills {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {};
	}
	// The old format was a list of recommended skill IDs without the created skill IDs.
	// A delete cannot clear those entries, so they are dropped.
	if (!isRecord(parsed)) return {};
	const added: AddedRecommendedSkills = {};
	for (const { id } of RECOMMENDED_SKILLS) {
		const skillIds = parsed[id];
		if (!Array.isArray(skillIds)) continue;
		const valid = skillIds.filter((skillId): skillId is string => typeof skillId === 'string');
		if (valid.length > 0) added[id] = valid;
	}
	return added;
}

export function useRecommendedSkillsExperiment() {
	const posthogStore = usePostHog();
	const telemetry = useTelemetry();
	const addedSkills = useLocalStorage<AddedRecommendedSkills>(
		LOCAL_STORAGE_ADDED_RECOMMENDED_SKILLS,
		{},
		{
			flush: 'sync',
			serializer: { read: readAddedSkills, write: (value) => JSON.stringify(value) },
		},
	);

	const addedSkillIds = computed(() =>
		RECOMMENDED_SKILLS.map(({ id }) => id).filter((id) => (addedSkills.value[id]?.length ?? 0) > 0),
	);

	const currentVariant = computed(() =>
		posthogStore.getVariant(RECOMMENDED_SKILLS_EXPERIMENT.name),
	);
	const treatment = computed(() => getRecommendedSkillsTreatment(currentVariant.value));
	const showRecommendedSkills = computed(() => treatment.value !== undefined);
	const showDiscovery = computed(() => treatment.value === RECOMMENDED_SKILLS_EXPERIMENT.discovery);
	const hasVariant = computed(
		() =>
			showRecommendedSkills.value || currentVariant.value === RECOMMENDED_SKILLS_EXPERIMENT.control,
	);

	function trackExposure() {
		posthogStore.trackExposure(RECOMMENDED_SKILLS_EXPERIMENT.name);
	}

	function trackCardsShown(entryPoint: RecommendedSkillsEntryPoint) {
		if (!treatment.value) return;
		telemetry.track(
			TELEMETRY_EVENT.CONTEXT.USER_VIEWED_RECOMMENDED_SKILLS,
			getExperimentTelemetryPayload(RECOMMENDED_SKILLS_EXPERIMENT, treatment.value, {
				entry_point: entryPoint,
			}),
		);
	}

	function trackSkillAdded(
		recommendedSkillId: RecommendedSkillId,
		skillId: string | undefined,
		entryPoint: RecommendedSkillsEntryPoint,
	) {
		// Without the created skill ID, a later delete could not clear the "Added" state.
		const skillIds = addedSkills.value[recommendedSkillId] ?? [];
		if (skillId && !skillIds.includes(skillId)) {
			addedSkills.value = { ...addedSkills.value, [recommendedSkillId]: [...skillIds, skillId] };
		}
		if (!treatment.value) return;
		telemetry.track(
			TELEMETRY_EVENT.CONTEXT.USER_ADDED_RECOMMENDED_SKILL,
			getExperimentTelemetryPayload(RECOMMENDED_SKILLS_EXPERIMENT, treatment.value, {
				recommended_skill_id: recommendedSkillId,
				...(skillId ? { skill_id: skillId } : {}),
				entry_point: entryPoint,
			}),
		);
	}

	/** Call after a skill is deleted, so its recommended skill no longer shows as added. */
	function forgetDeletedSkill(skillId: string) {
		const next: AddedRecommendedSkills = {};
		let changed = false;
		for (const { id } of RECOMMENDED_SKILLS) {
			const skillIds = addedSkills.value[id];
			if (!skillIds) continue;
			const remaining = skillIds.filter((item) => item !== skillId);
			if (remaining.length !== skillIds.length) changed = true;
			if (remaining.length > 0) next[id] = remaining;
		}
		if (changed) addedSkills.value = next;
	}

	return {
		showRecommendedSkills,
		showDiscovery,
		hasVariant,
		addedSkillIds,
		trackExposure,
		trackCardsShown,
		trackSkillAdded,
		forgetDeletedSkill,
	};
}
