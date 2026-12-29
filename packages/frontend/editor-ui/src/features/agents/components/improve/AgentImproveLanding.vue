<script setup lang="ts">
/**
 * The top of the Improve tab. It answers one question: is there a better model for this agent?
 *
 * When the background check found one, a suggestion leads the tab: what to switch to and why, with
 * Apply to draft and See the tests. When it found none, a quiet line says so. The table under it is
 * the evidence: the current model first, then the models we and you tried. A click on a row opens
 * the page of the model. Test a model sits over the table, not in it.
 */
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import AgentImproveModelTable, {
	type AddModelOption,
	type ModelTableRow,
} from '@/features/agents/components/improve/AgentImproveModelTable.vue';
import type { ImproveSlotState } from '@/features/agents/utils/improve-landing';

const props = defineProps<{
	/** The current model, our suggestion, and the models you added, in this order. */
	rows: ModelTableRow[];
	state: ImproveSlotState;
	/** The user can run the agent: Test a model shows. */
	canTry: boolean;
	/** The user can change the agent: Apply to draft shows. */
	canApply: boolean;
	/** The models that Test a model offers. Without them, it opens the comparison dialog. */
	addOptions?: AddModelOption[];
	/**
	 * A design demo. Its intro says that we check the agent all the time. Real data cannot say so
	 * until automatic checks exist.
	 */
	demo?: boolean;
}>();

const emit = defineEmits<{
	open: [id: string];
	apply: [id: string];
	undo: [];
	tryModel: [modelKey?: string];
}>();

const i18n = useI18n();

const suggestion = computed(() => props.rows.find((row) => row.tone === 'suggestion'));

/** Too few examples to compare: you cannot add a model yet. */
const addDisabledReason = computed(() =>
	props.state === 'few' ? i18n.baseText('agentImprove.tryDisabled') : undefined,
);

const addItems = computed<Array<DropdownMenuItemProps<string>>>(() =>
	(props.addOptions ?? []).map((option) => ({ id: option.value, label: option.label })),
);

/** The quiet line when there is no suggestion. */
const note = computed(() => {
	if (props.state === 'none') return i18n.baseText('agentImprove.note.none');
	if (props.state === 'few') return i18n.baseText('agentImprove.note.few');
	return undefined;
});

const suggestionName = computed(() => suggestion.value?.model ?? suggestion.value?.label ?? '');
</script>

<template>
	<section
		:class="$style.landing"
		:aria-label="i18n.baseText('agentImprove.title')"
		data-test-id="agent-improve-landing"
	>
		<!-- The decision first: what to switch to, and why. -->
		<div v-if="suggestion" :class="$style.suggestion" data-test-id="agent-improve-suggestion">
			<span :class="$style.suggestionIcon" aria-hidden="true">
				<N8nIcon icon="sparkles" :size="16" />
			</span>
			<div :class="$style.suggestionText">
				<N8nText tag="h3" step="md" bold color="text-dark" data-test-id="agent-improve-suggestion-title">{{
					suggestion.applied
						? i18n.baseText('agentImprove.suggestion.appliedTitle', {
								interpolate: { model: suggestionName },
							})
						: i18n.baseText('agentImprove.suggestion.title', {
								interpolate: { model: suggestionName },
							})
				}}</N8nText>
				<N8nText step="sm" color="text-base" data-test-id="agent-improve-suggestion-summary">{{
					suggestion.applied ? i18n.baseText('agentImprove.models.applied') : suggestion.summary
				}}</N8nText>
			</div>
			<div :class="$style.suggestionActions">
				<N8nButton
					v-if="suggestion.openable"
					variant="outline"
					size="small"
					data-test-id="agent-improve-suggestion-tests"
					@click="emit('open', suggestion.id)"
					>{{ i18n.baseText('agentImprove.suggestion.seeTests') }}</N8nButton
				>
				<N8nButton
					v-if="canApply && suggestion.applied"
					variant="outline"
					size="small"
					data-test-id="agent-improve-undo"
					@click="emit('undo')"
					>{{ i18n.baseText('agentImprove.models.undo') }}</N8nButton
				>
				<N8nButton
					v-else-if="canApply"
					variant="solid"
					size="small"
					data-test-id="agent-improve-apply"
					@click="emit('apply', suggestion.id)"
					>{{ i18n.baseText('agentImprove.models.apply') }}</N8nButton
				>
			</div>
		</div>

		<div
			v-else-if="note"
			:class="$style.note"
			data-test-id="agent-improve-note"
			:data-state="state"
		>
			<N8nIcon
				:icon="state === 'few' ? 'info' : 'circle-check'"
				size="small"
				:class="$style.noteIcon"
			/>
			<N8nText step="sm" color="text-base">{{ note }}</N8nText>
		</div>

		<div :class="$style.tableHead">
			<div :class="$style.tableTitle">
				<N8nText tag="h3" step="sm" bold color="text-dark">{{
					i18n.baseText('agentImprove.title')
				}}</N8nText>
				<N8nText step="xs" color="text-light" data-test-id="agent-improve-intro">{{
					i18n.baseText(demo ? 'agentImprove.intro' : 'agentImprove.introManual')
				}}</N8nText>
			</div>
			<template v-if="canTry">
				<N8nDropdownMenu
					v-if="addItems.length && !addDisabledReason"
					:items="addItems"
					placement="bottom-end"
					data-test-id="agent-improve-add-menu"
					@select="emit('tryModel', $event)"
				>
					<template #trigger>
						<N8nButton
							variant="outline"
							size="small"
							icon="plus"
							data-test-id="agent-improve-try-another"
							>{{ i18n.baseText('agentImprove.addModel') }}</N8nButton
						>
					</template>
				</N8nDropdownMenu>
				<N8nButton
					v-else
					variant="outline"
					size="small"
					icon="plus"
					:disabled="Boolean(addDisabledReason)"
					:title="addDisabledReason"
					data-test-id="agent-improve-try-another"
					@click="emit('tryModel')"
					>{{ i18n.baseText('agentImprove.addModel') }}</N8nButton
				>
			</template>
		</div>

		<AgentImproveModelTable
			:rows="rows"
			:table-label="i18n.baseText('agentImprove.title')"
			show-head
			:can-apply="canApply"
			@open="emit('open', $event)"
			@apply="emit('apply', $event)"
			@undo="emit('undo')"
		/>
	</section>
</template>

<style module lang="scss">
.landing {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	min-width: 0;
}

// The suggestion: one calm card with the decision and its two actions. No tint over the page.
.suggestion {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--sm);
	padding: var(--spacing--md);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--xs);
}

.suggestionIcon {
	display: grid;
	place-items: center;
	flex: none;
	width: var(--spacing--xl);
	height: var(--spacing--xl);
	border-radius: var(--radius--lg);
	background-color: color-mix(in srgb, var(--assistant--color--highlight-1) 14%, transparent);
	color: var(--text-color);
}

.suggestionText {
	display: flex;
	flex: 1 1 18rem;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;

	h3 {
		margin: 0;
	}
}

.suggestionActions {
	display: flex;
	gap: var(--spacing--2xs);
	margin-inline-start: auto;
}

.note {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.noteIcon {
	flex-shrink: 0;
	color: var(--text-color--subtle);
}

.tableHead {
	display: flex;
	align-items: flex-end;
	justify-content: space-between;
	gap: var(--spacing--sm);
	margin-top: var(--spacing--xs);
	margin-bottom: calc(-1 * var(--spacing--2xs));
}

.tableTitle {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;

	h3 {
		margin: 0;
	}
}
</style>
