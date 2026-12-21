import type { TabOptions } from '@n8n/design-system';
import type { ComputedRef } from 'vue';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { LocationQueryValue } from 'vue-router';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import { useAgentEvalsFlag } from '@/features/ai/evaluation.ee/composables/useAgentEvalsFlag';
import { useAgentsModelComparisonFlag } from './useAgentsModelComparisonFlag';
import { COMPARISON_QUERY_PARAM, EXECUTIONS_SECTION_KEY, IMPROVE_SECTION_KEY } from '../constants';

export type AgentBuilderMainTab = TabOptions<
	'agent' | 'knowledge' | 'sessions' | 'improve' | 'settings' | 'evals'
>;

type AgentBuilderSection =
	| 'knowledge'
	| typeof EXECUTIONS_SECTION_KEY
	| typeof IMPROVE_SECTION_KEY
	| 'settings'
	| 'evals'
	| null;

const SECTION_QUERY_PARAM = 'section';

function getSectionFromQuery(
	section: LocationQueryValue | LocationQueryValue[] | undefined,
	isEvalsEnabled: boolean,
	isImproveEnabled: boolean,
): AgentBuilderSection {
	const value = Array.isArray(section) ? section[0] : section;
	if (value === 'knowledge' || value === EXECUTIONS_SECTION_KEY || value === 'settings') {
		return value;
	}
	// A deep link to the evals surface falls back to the default tab while the
	// flag is off, rather than selecting a tab that isn't in the row.
	if (value === 'evals' && isEvalsEnabled) return 'evals';
	if (value === IMPROVE_SECTION_KEY && isImproveEnabled) return IMPROVE_SECTION_KEY;
	return null;
}

function getSectionFromTab(tab: AgentBuilderMainTab['value']): AgentBuilderSection {
	if (tab === 'knowledge') return 'knowledge';
	if (tab === 'sessions') return EXECUTIONS_SECTION_KEY;
	if (tab === 'improve') return IMPROVE_SECTION_KEY;
	if (tab === 'settings') return 'settings';
	if (tab === 'evals') return 'evals';
	return null;
}

export function useAgentBuilderMainTabs({
	executionsCount,
	failedSessionCount = computed(() => 0),
	routeBacked = computed(() => true),
}: {
	executionsCount: ComputedRef<number>;
	failedSessionCount?: ComputedRef<number>;
	routeBacked?: ComputedRef<boolean>;
}) {
	const route = useRoute();
	const router = useRouter();
	const i18n = useI18n();
	const isEvalsEnabled = useAgentEvalsFlag();
	const isImproveEnabled = useAgentsModelComparisonFlag();
	const selectedSection = ref<AgentBuilderSection>(null);

	async function setSelectedSection(section: AgentBuilderSection) {
		selectedSection.value = section;
		if (!routeBacked.value) return;
		await router.replace({
			query: {
				...route.query,
				[SECTION_QUERY_PARAM]: section ?? undefined,
				// An open report belongs to the Improve tab. Another tab closes it.
				...(section === IMPROVE_SECTION_KEY ? {} : { [COMPARISON_QUERY_PARAM]: undefined }),
			},
		});
	}

	const activeMainTab = computed<AgentBuilderMainTab['value']>({
		get() {
			if (selectedSection.value === 'knowledge') return 'knowledge';
			if (selectedSection.value === EXECUTIONS_SECTION_KEY) return 'sessions';
			if (selectedSection.value === IMPROVE_SECTION_KEY) return 'improve';
			if (selectedSection.value === 'settings') return 'settings';
			if (selectedSection.value === 'evals') return 'evals';
			return 'agent';
		},
		set(tab) {
			void setSelectedSection(getSectionFromTab(tab));
		},
	});

	const mainTabOptions = computed<AgentBuilderMainTab[]>(() => [
		{ label: i18n.baseText('agents.builder.header.tab.agent'), value: 'agent' },
		{
			label: i18n.baseText('agents.builder.header.tab.knowledge' as BaseTextKey),
			value: 'knowledge',
		},
		{
			label: i18n.baseText('agents.builder.header.tab.executions'),
			value: 'sessions',
			icon: failedSessionCount.value > 0 ? 'circle-alert' : undefined,
			iconColor: failedSessionCount.value > 0 ? 'danger' : undefined,
			tooltip:
				failedSessionCount.value > 0
					? i18n.baseText('agentSessions.flagCard.title', {
							adjustToNumber: failedSessionCount.value,
							interpolate: { count: String(failedSessionCount.value) },
						})
					: undefined,
		},
		// The model comparisons live here. Absent while the flag is off, like the Evals tab.
		...(isImproveEnabled.value
			? [{ label: i18n.baseText('agents.builder.header.tab.improve'), value: 'improve' as const }]
			: []),
		{
			label: i18n.baseText('agents.builder.header.tab.settings' as BaseTextKey),
			value: 'settings',
		},
		// Absent rather than disabled while the flag is off — a disabled tab
		// advertises a surface the user has no way to reach.
		...(isEvalsEnabled.value
			? [
					{
						label: i18n.baseText('agents.builder.header.tab.agentEvals'),
						value: 'evals' as const,
					},
				]
			: []),
	]);

	const executionsDescription = computed(() =>
		i18n.baseText('agents.builder.executions.count', {
			adjustToNumber: executionsCount.value,
			interpolate: { count: String(executionsCount.value) },
		}),
	);

	// The flag is a watch source, not just read inside: PostHog resolves after the
	// first frame, so a `?section=evals` or `?section=improve` deep link has to be re-derived once the
	// flag arrives or it would stay collapsed to the default tab.
	watch(
		() =>
			[
				routeBacked.value,
				route.query[SECTION_QUERY_PARAM],
				isEvalsEnabled.value,
				isImproveEnabled.value,
			] as const,
		([isRouteBacked, section, evalsEnabled, improveEnabled]) => {
			if (!isRouteBacked) return;
			selectedSection.value = getSectionFromQuery(section, evalsEnabled, improveEnabled);
		},
		{ immediate: true },
	);

	// The Improve tab leaves the row when the flag turns off. Do not keep its panel open: go back to
	// the default tab, and take the tab and its open report out of the URL. This also covers the
	// builder that is not backed by the route.
	watch(isImproveEnabled, (enabled) => {
		if (enabled) return;
		const improveInUrl =
			routeBacked.value && route.query[SECTION_QUERY_PARAM] === IMPROVE_SECTION_KEY;
		if (selectedSection.value === IMPROVE_SECTION_KEY || improveInUrl) {
			void setSelectedSection(null);
		}
	});

	return {
		activeMainTab,
		mainTabOptions,
		executionsDescription,
	};
}
