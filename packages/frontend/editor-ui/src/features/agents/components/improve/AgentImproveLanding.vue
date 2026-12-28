<script setup lang="ts">
/**
 * The top of the Improve tab: one table of models on your examples. Now comes first, then our
 * suggestion when the background check found one, then the models you added, and last a row that
 * adds a model. A short note under the table says when no model did better, or when there are too
 * few examples to compare.
 *
 * The rows are one radio group, so only one row is selected on the page.
 */
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, useId } from 'vue';

import AgentImproveModelTable, {
	type AddModelOption,
	type ModelTableRow,
} from '@/features/agents/components/improve/AgentImproveModelTable.vue';
import type { ImproveSlotState } from '@/features/agents/utils/improve-landing';

const props = defineProps<{
	/** Now, our suggestion, and the models you added, in this order. */
	rows: ModelTableRow[];
	state: ImproveSlotState;
	selectedId: string;
	/** The user can run the agent: the add row shows. */
	canTry: boolean;
	/** The user can change the agent: Apply to draft shows. */
	canApply: boolean;
	/** The models that the add row offers. Without them, it opens the comparison dialog. */
	addOptions?: AddModelOption[];
	/**
	 * A design demo. Its intro says that we check the agent all the time. Real data cannot say so
	 * until automatic checks exist.
	 */
	demo?: boolean;
}>();

const emit = defineEmits<{
	select: [id: string];
	open: [id: string];
	apply: [id: string];
	undo: [];
	tryModel: [modelKey?: string];
}>();

const i18n = useI18n();
const radioName = useId();

/** Too few examples to compare: you cannot add a model yet. */
const addDisabledReason = computed(() =>
	props.state === 'few' ? i18n.baseText('agentImprove.tryDisabled') : undefined,
);

/** The note under the table. Not with a suggestion, which is its own row. */
const note = computed(() => {
	if (props.state === 'none') return i18n.baseText('agentImprove.note.none');
	if (props.state === 'few') return i18n.baseText('agentImprove.note.few');
	return undefined;
});
</script>

<template>
	<section
		:class="$style.landing"
		:aria-label="i18n.baseText('agentImprove.title')"
		data-test-id="agent-improve-landing"
	>
		<N8nText
			tag="p"
			step="sm"
			color="text-light"
			:class="$style.intro"
			data-test-id="agent-improve-intro"
			>{{ i18n.baseText(demo ? 'agentImprove.intro' : 'agentImprove.introManual') }}</N8nText
		>

		<AgentImproveModelTable
			:rows="rows"
			:selected-id="selectedId"
			:radio-name="radioName"
			:table-label="i18n.baseText('agentImprove.title')"
			show-head
			:can-apply="canApply"
			:can-add="canTry"
			:add-options="addOptions"
			:add-disabled-reason="addDisabledReason"
			@select="emit('select', $event)"
			@open="emit('open', $event)"
			@apply="emit('apply', $event)"
			@undo="emit('undo')"
			@add="emit('tryModel', $event)"
		/>

		<div
			v-if="note"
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
	</section>
</template>

<style module lang="scss">
.landing {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	min-width: 0;
}

.intro {
	margin: 0;
}

// A quiet line under the table: no card, one line of plain words.
.note {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-top: calc(-1 * var(--spacing--2xs));
	padding-inline-start: var(--spacing--sm);
}

.noteIcon {
	flex-shrink: 0;
	color: var(--text-color--subtle);
}
</style>
