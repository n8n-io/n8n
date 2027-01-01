import type { SkillDetail } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useDocumentVisibility, useEventListener, useIntervalFn } from '@vueuse/core';
import isEqual from 'lodash/isEqual';
import { onScopeDispose, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue';

import { SKILL_UPDATE_CHECK_INTERVAL } from '@/app/constants/durations';
import { getSkillDetail } from '@/features/agents/composables/useAgentApi';
import type { AgentSkill } from '@/features/agents/types';

function content(skill: AgentSkill) {
	return {
		name: skill.name,
		description: skill.description,
		instructions: skill.instructions,
		references: skill.references ?? [],
	};
}

/** Checks for saved changes without replacing the open editor's content. */
export function useSkillUpdates(options: {
	skillId: MaybeRefOrGetter<string | undefined>;
	baseline: MaybeRefOrGetter<AgentSkill>;
	skillHash?: MaybeRefOrGetter<string | undefined>;
	enabled: MaybeRefOrGetter<boolean>;
	busy: MaybeRefOrGetter<boolean>;
}) {
	const rootStore = useRootStore();
	const visibility = useDocumentVisibility();
	const update = shallowRef<SkillDetail>();
	let request = 0;
	let active = true;

	async function checkForUpdates() {
		const id = toValue(options.skillId);
		if (!active || !id || !toValue(options.enabled) || toValue(options.busy)) return;
		const currentRequest = ++request;
		const baseline = toValue(options.baseline);
		const skillHash = toValue(options.skillHash);
		try {
			const detail = await getSkillDetail(rootStore.restApiContext, id);
			if (!active || request !== currentRequest || toValue(options.busy)) return;
			const unchanged =
				skillHash !== undefined
					? detail.skillHash === skillHash
					: isEqual(content(detail.skill), content(baseline));
			update.value = unchanged ? undefined : detail;
		} catch {
			// Background checks must not interrupt editing. Save still checks the stored version.
		}
	}

	watch(
		[
			() => toValue(options.skillId),
			() => toValue(options.baseline),
			() => toValue(options.skillHash),
			() => toValue(options.enabled),
		],
		() => {
			request++;
			update.value = undefined;
		},
		{ flush: 'sync' },
	);
	watch(
		() => toValue(options.busy),
		() => request++,
		{ flush: 'sync' },
	);

	function checkWhenVisible() {
		if (visibility.value === 'visible') void checkForUpdates();
	}
	useIntervalFn(checkWhenVisible, SKILL_UPDATE_CHECK_INTERVAL);
	useEventListener('focus', checkWhenVisible);
	watch(visibility, checkWhenVisible);
	onScopeDispose(() => {
		active = false;
		request++;
	});

	return { update, checkForUpdates };
}
