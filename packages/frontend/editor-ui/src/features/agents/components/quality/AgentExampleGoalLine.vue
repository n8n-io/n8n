<script setup lang="ts">
/**
 * The quiet line at the top of an open example: its goal, which the builder can edit in place, and
 * the result of the last check, which links to that comparison in Quality. A builder who can edit
 * the agent changes the goal in place. It shows once a comparison has found it.
 */
import { useToast } from '@n8n/composables/useToast';
import { N8nIcon, N8nInlineTextEdit, N8nLink, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import { AGENT_BUILDER_VIEW, QUALITY_SECTION_KEY } from '@/features/agents/constants';
import { exampleLastResult } from '@/features/agents/utils/example-result';

const props = defineProps<{
	projectId: string;
	agentId: string;
	threadId: string;
}>();

const i18n = useI18n();
const toast = useToast();
const { canUpdate } = useAgentPermissions(() => props.projectId);
const goldCasesStore = useAgentGoldCasesStore();
const comparisonsStore = useAgentComparisonsStore();

const goal = computed(() => goldCasesStore.goalFor(props.threadId));
const author = computed(() => goldCasesStore.authorFor(props.threadId));

// The inline editor already skips an empty or an unchanged value.
async function onGoalChange(value: string) {
	try {
		await goldCasesStore.setGoal(props.projectId, props.agentId, props.threadId, value.trim());
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.example.goalError'));
	}
}

onMounted(async () => {
	try {
		await comparisonsStore.list(props.projectId, props.agentId);
		await Promise.all(
			comparisonsStore.summaries
				.filter((item) => item.status === 'completed' && !comparisonsStore.reports[item.id])
				.map(
					async (item) =>
						await comparisonsStore
							.load(props.projectId, props.agentId, item.id)
							.catch(() => undefined),
				),
		);
	} catch {
		// Without comparisons the line says that no check ran yet.
	}
});

const result = computed(() =>
	exampleLastResult(props.threadId, Object.values(comparisonsStore.reports)),
);

const resultText = computed(() => {
	const value = result.value;
	if (!value) return i18n.baseText('agentSessions.example.notChecked');
	if (value.kind === 'reached') return i18n.baseText('agentSessions.example.lastReached');
	return i18n.baseText('agentSessions.example.notReachedSince', {
		interpolate: { date: convertToDisplayDate(value.since).date },
	});
});

const resultRoute = computed(() =>
	result.value
		? {
				name: AGENT_BUILDER_VIEW,
				params: { projectId: props.projectId, agentId: props.agentId },
				query: { section: QUALITY_SECTION_KEY, comparison: result.value.comparisonId },
			}
		: undefined,
);
</script>

<template>
	<div :class="$style.line" data-test-id="agent-example-goal-line">
		<div :class="$style.goal">
			<template v-if="goal || canUpdate">
				<N8nText size="small" color="text-light" :class="$style.label">{{
					i18n.baseText('agentSessions.example.goal')
				}}</N8nText>
				<N8nInlineTextEdit
					:model-value="goal ?? ''"
					:placeholder="i18n.baseText('agentSessions.example.goalPlaceholder')"
					:max-length="1000"
					max-width="40rem"
					:min-width="160"
					:read-only="!canUpdate"
					:aria-label="i18n.baseText('agentSessions.example.goalEdit')"
					data-test-id="agent-example-goal"
					@update:model-value="onGoalChange"
				/>
			</template>
			<N8nText
				v-if="author"
				size="small"
				color="text-light"
				:class="$style.author"
				data-test-id="agent-example-author"
				>{{
					i18n.baseText('agentSessions.example.addedBy', { interpolate: { name: author } })
				}}</N8nText
			>
		</div>
		<span
			:class="$style.result"
			:data-result="result?.kind ?? 'none'"
			data-test-id="agent-example-result"
		>
			<N8nIcon
				v-if="result"
				:icon="result.kind === 'reached' ? 'circle-check' : 'circle-x'"
				size="small"
				:class="result.kind === 'reached' ? $style.reached : $style.notReached"
			/>
			<N8nLink v-if="resultRoute" :to="resultRoute" size="small" theme="text">{{
				resultText
			}}</N8nLink>
			<N8nText v-else size="small" color="text-light">{{ resultText }}</N8nText>
		</span>
	</div>
</template>

<style module lang="scss">
.line {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs) var(--spacing--md);
	padding: var(--spacing--2xs) var(--spacing--lg);
	border-bottom: var(--border-width) var(--border-style) var(--border-color);
}

.goal {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
	font-size: var(--font-size--sm);
}

.label,
.author {
	flex-shrink: 0;
}

.result {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	white-space: nowrap;
}

.reached {
	color: var(--color--success);
}

.notReached {
	color: var(--color--danger);
}
</style>
