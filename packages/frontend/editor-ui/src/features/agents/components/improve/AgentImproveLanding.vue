<script setup lang="ts">
/**
 * The top of the Improve tab, as separate cards in one column:
 *
 * 1. At launch and now.
 * 2. Under now, one of: our suggestion, joined to now by a short dashed line; or a subtle note
 *    that no model did better, or that there are too few gold cases.
 * 3. The models you test, under "Testing other models", once there is one.
 * 4. "Try another model", which starts a model comparison.
 *
 * The rows of all cards are one radio group, so only one row is selected on the page.
 */
import { N8nButton, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, useId } from 'vue';

import AgentImproveModelTable, {
	type ModelTableRow,
} from '@/features/agents/components/improve/AgentImproveModelTable.vue';
import type { ImproveSlotState } from '@/features/agents/utils/improve-landing';

const props = defineProps<{
	/** At launch and now. */
	baselineRows: ModelTableRow[];
	/** Our suggestion, when `state` is `suggestion`. */
	suggestionRows: ModelTableRow[];
	/** The models you test. */
	triedRows: ModelTableRow[];
	state: ImproveSlotState;
	selectedId: string;
	/** The user can run the agent: "Try another model" shows. */
	canTry: boolean;
	/** The user can change the agent: Apply to draft shows. */
	canApply: boolean;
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
	tryModel: [];
}>();

const i18n = useI18n();
const radioName = useId();

/** Too few gold cases to compare: you cannot try a model yet. */
const tryDisabled = computed(() => props.state === 'few');

const note = computed(() =>
	props.state === 'few'
		? i18n.baseText('agentImprove.note.few')
		: i18n.baseText('agentImprove.note.none'),
);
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
			:rows="baselineRows"
			:selected-id="selectedId"
			:radio-name="radioName"
			:table-label="
				i18n.baseText(demo ? 'agentImprove.baselineTitle' : 'agentImprove.baselineTitleReal')
			"
			show-head
		/>

		<Transition
			mode="out-in"
			:enter-from-class="$style.blockHidden"
			:leave-to-class="$style.blockHidden"
			:enter-active-class="$style.blockEnter"
			:leave-active-class="$style.blockLeave"
		>
			<!-- Our suggestion hangs from now on a short dashed line. -->
			<div
				v-if="state === 'suggestion' && suggestionRows.length"
				key="suggestion"
				:class="$style.suggestion"
				data-test-id="agent-improve-suggestion"
			>
				<span :class="$style.connector" aria-hidden="true" />
				<AgentImproveModelTable
					:rows="suggestionRows"
					:selected-id="selectedId"
					:radio-name="radioName"
					:table-label="i18n.baseText('agentImprove.role.suggestion')"
					tone="suggestion"
					:can-apply="canApply"
					@select="emit('select', $event)"
					@open="emit('open', $event)"
					@apply="emit('apply', $event)"
					@undo="emit('undo')"
				/>
			</div>

			<!-- With real comparisons, no note: the tab makes no claim until the backend recommends. -->
			<div
				v-else-if="state !== 'neutral'"
				:key="state"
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
		</Transition>

		<Transition
			:enter-from-class="$style.blockHidden"
			:leave-to-class="$style.blockHidden"
			:enter-active-class="$style.blockEnter"
			:leave-active-class="$style.blockLeave"
		>
			<div v-if="triedRows.length" :class="$style.tried" data-test-id="agent-improve-tried">
				<N8nText tag="h3" step="sm" bold color="text-dark" :class="$style.triedTitle">{{
					i18n.baseText('agentImprove.testingTitle')
				}}</N8nText>
				<AgentImproveModelTable
					:rows="triedRows"
					:selected-id="selectedId"
					:radio-name="radioName"
					:table-label="i18n.baseText('agentImprove.testingTitle')"
					:can-apply="canApply"
					@select="emit('select', $event)"
					@open="emit('open', $event)"
					@apply="emit('apply', $event)"
					@undo="emit('undo')"
				/>
			</div>
		</Transition>

		<div v-if="canTry" :class="$style.tryRow">
			<N8nTooltip
				v-if="tryDisabled"
				as-child
				:content="i18n.baseText('agentImprove.tryDisabled')"
				placement="right"
			>
				<N8nButton
					variant="outline"
					size="small"
					icon="plus"
					disabled
					focusable-when-disabled
					data-test-id="agent-improve-try-another"
					>{{ i18n.baseText('agentImprove.tryAnother') }}</N8nButton
				>
			</N8nTooltip>
			<N8nButton
				v-else
				variant="outline"
				size="small"
				icon="plus"
				data-test-id="agent-improve-try-another"
				@click="emit('tryModel')"
				>{{ i18n.baseText('agentImprove.tryAnother') }}</N8nButton
			>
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

// The dashed line takes the place of the gap between now and the suggestion.
.suggestion {
	display: flex;
	flex-direction: column;
	align-items: stretch;
	margin-top: calc(-1 * var(--spacing--md));
}

.connector {
	align-self: center;
	height: var(--spacing--xl);
	border-left: var(--border-width) dashed var(--border-color);
}

// A subtle card under now: no shadow, a quiet fill, and one line of plain words.
.note {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--xl);
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border-width) solid var(--border-color--subtle);
	border-radius: calc(var(--radius) + var(--spacing--5xs));
	background-color: var(--background--subtle);
}

.noteIcon {
	flex-shrink: 0;
	color: var(--text-color--subtle);
}

.tried {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.triedTitle {
	margin: 0;
	padding-inline-start: var(--spacing--sm);
}

.tryRow {
	display: flex;
}

// A card that comes or goes fades with a short rise. It never moves the data people read.
.blockEnter {
	transition:
		opacity var(--duration--snappy) var(--easing--ease-out-quint),
		transform var(--duration--snappy) var(--easing--ease-out-quint);
}

.blockLeave {
	transition:
		opacity 150ms var(--easing--ease-out-quint),
		transform 150ms var(--easing--ease-out-quint);
}

.blockHidden {
	opacity: 0;
	transform: translateY(calc(-1 * var(--spacing--4xs)));
}

@media (prefers-reduced-motion: reduce) {
	.blockEnter,
	.blockLeave {
		transition: opacity 150ms ease-out;
	}

	.blockHidden {
		transform: none;
	}
}
</style>
