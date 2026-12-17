<script setup lang="ts">
/**
 * The top of the Quality tab, as separate cards in one column grid:
 *
 * 1. The model of now.
 * 2. Under now, one of: a scheduled check that still runs, or a subtle note that there are too few
 *    examples to compare.
 * 3. The models the builder tests, under "Testing other models", once there is one.
 * 4. "Try another model", which adds a model to the third card.
 *
 * The rows of all cards are one radio group, so only one row is selected on the page.
 */
import { N8nButton, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref, useId, useTemplateRef, watch } from 'vue';

import AgentModelSelector from '@/features/agents/components/AgentModelSelector.vue';
import AgentQualityModelTable, {
	type ModelTableRow,
} from '@/features/agents/components/quality/AgentQualityModelTable.vue';
import AgentRunTile from '@/features/agents/components/runs/AgentRunTile.vue';
import type {
	AgentRunLineData,
	AgentRunPhase,
} from '@/features/agents/components/runs/agentRunTile.types';
import type {
	AgentCredentialsByProvider,
	AgentModelProvider,
	AgentModelSelection,
	AgentModelsByProvider,
} from '@/features/agents/model-providers';
import type { ImproveSlotState } from '@/features/agents/utils/quality-landing';

export interface CheckRun {
	phase: AgentRunPhase;
	lines: AgentRunLineData[];
	focusLineId?: string;
	startedAt?: number;
}

const props = defineProps<{
	/** The model of now. */
	baselineRows: ModelTableRow[];
	/** The models the builder tests. */
	triedRows: ModelTableRow[];
	state: ImproveSlotState;
	/** The run tile of the check, when `state` is `checking`. */
	checkRun?: CheckRun;
	selectedId: string;
	projectId: string;
	/** The models you can still try, for the model selector. */
	tryModels: AgentModelsByProvider;
	tryCredentials: AgentCredentialsByProvider | null;
	modelsLoading: boolean;
	/** The person can dismiss a model with Keep current. */
	canKeep?: boolean;
}>();

const emit = defineEmits<{
	select: [id: string];
	open: [id: string];
	remove: [id: string];
	apply: [];
	undo: [];
	keep: [id: string];
	undoDismissal: [id: string];
	retry: [id: string];
	pickModel: [selection: AgentModelSelection];
	selectCredential: [provider: AgentModelProvider, credentialId: string | null];
}>();

const i18n = useI18n();

/**
 * The running check updates itself: its lines, its elapsed time and its light. A user who reads it
 * can pause what it shows. The check goes on, and Resume shows where it is now.
 */
const checkPaused = ref(false);
const pausedCheckRun = ref<CheckRun | undefined>();
const shownCheckRun = computed(() => (checkPaused.value ? pausedCheckRun.value : props.checkRun));
function toggleCheckPaused() {
	pausedCheckRun.value = checkPaused.value ? undefined : props.checkRun;
	checkPaused.value = !checkPaused.value;
}
// A new check starts shown live.
watch(
	() => props.state,
	(state) => {
		if (state !== 'checking') {
			checkPaused.value = false;
			pausedCheckRun.value = undefined;
		}
	},
);
const radioName = useId();
const selector = useTemplateRef('selector');

/** Too few examples to compare: you cannot try a model yet. */
const tryDisabled = computed(() => props.state === 'few');

const note = computed(() => i18n.baseText('agentQuality.models.note.few'));
</script>

<template>
	<section
		:class="$style.landing"
		:aria-label="i18n.baseText('agentQuality.models.title')"
		data-test-id="agent-quality-landing"
	>
		<N8nText tag="p" step="sm" color="text-light" :class="$style.intro">{{
			i18n.baseText('agentQuality.models.intro')
		}}</N8nText>

		<AgentQualityModelTable
			:rows="baselineRows"
			:selected-id="selectedId"
			:radio-name="radioName"
			:table-label="i18n.baseText('agentQuality.models.baselineTitle')"
			show-head
		/>

		<Transition
			mode="out-in"
			:enter-from-class="$style.blockHidden"
			:leave-to-class="$style.blockHidden"
			:enter-active-class="$style.blockEnter"
			:leave-active-class="$style.blockLeave"
		>
			<!-- A scheduled check that still runs: its run tile is the card. -->
			<div
				v-if="state === 'checking'"
				key="checking"
				:class="$style.checking"
				role="status"
				data-test-id="agent-quality-checking"
			>
				<AgentRunTile
					v-if="shownCheckRun"
					:title="i18n.baseText('agentQuality.models.note.checking')"
					:phase="shownCheckRun.phase"
					:lines="shownCheckRun.lines"
					:focus-line-id="shownCheckRun.focusLineId"
					:started-at="shownCheckRun.startedAt"
					:paused="checkPaused"
				/>
				<N8nButton
					v-if="shownCheckRun"
					variant="ghost"
					size="small"
					:icon="checkPaused ? 'play' : 'pause'"
					:class="$style.checkPause"
					:aria-pressed="checkPaused"
					data-test-id="agent-quality-checking-pause"
					@click="toggleCheckPaused"
					>{{
						i18n.baseText(
							checkPaused ? 'agentQuality.models.check.resume' : 'agentQuality.models.check.pause',
						)
					}}</N8nButton
				>
			</div>

			<div
				v-else-if="state === 'few'"
				:key="state"
				:class="$style.note"
				data-test-id="agent-quality-note"
				:data-state="state"
			>
				<span :class="$style.noteLine">
					<N8nIcon icon="info" size="small" :class="$style.noteIcon" />
					<N8nText step="sm" color="text-base">{{ note }}</N8nText>
				</span>
			</div>
		</Transition>

		<Transition
			:enter-from-class="$style.blockHidden"
			:leave-to-class="$style.blockHidden"
			:enter-active-class="$style.blockEnter"
			:leave-active-class="$style.blockLeave"
		>
			<div v-if="triedRows.length" :class="$style.tried" data-test-id="agent-quality-tried">
				<N8nText tag="h3" step="sm" bold color="text-dark" :class="$style.triedTitle">{{
					i18n.baseText('agentQuality.models.testingTitle')
				}}</N8nText>
				<AgentQualityModelTable
					:rows="triedRows"
					:selected-id="selectedId"
					:radio-name="radioName"
					:table-label="i18n.baseText('agentQuality.models.testingTitle')"
					@select="emit('select', $event)"
					@open="emit('open', $event)"
					@remove="emit('remove', $event)"
					@apply="emit('apply')"
					@undo="emit('undo')"
					:can-keep="canKeep"
					@keep="emit('keep', $event)"
					@undo-dismissal="emit('undoDismissal', $event)"
					@retry="emit('retry', $event)"
				/>
			</div>
		</Transition>

		<div :class="$style.tryRow">
			<N8nTooltip
				v-if="tryDisabled"
				as-child
				:content="i18n.baseText('agentQuality.models.tryDisabled')"
				placement="right"
			>
				<N8nButton
					variant="outline"
					size="small"
					icon="plus"
					disabled
					focusable-when-disabled
					data-test-id="agent-quality-try-another"
					>{{ i18n.baseText('agentQuality.models.tryAnother') }}</N8nButton
				>
			</N8nTooltip>
			<!--
				The button is the trigger. The model selector sits invisible under it, so its menu opens
				from the button with the same search, providers and credentials as the Build tab.
			-->
			<div v-else :class="$style.tryAnchor">
				<N8nButton
					variant="outline"
					size="small"
					icon="plus"
					data-test-id="agent-quality-try-another"
					@click="selector?.open()"
					>{{ i18n.baseText('agentQuality.models.tryAnother') }}</N8nButton
				>
				<div :class="$style.tryPicker" inert aria-hidden="true">
					<AgentModelSelector
						ref="selector"
						:selected-model="null"
						:credentials="tryCredentials"
						:models-by-provider="tryModels"
						:is-loading="modelsLoading"
						:project-id="projectId"
						data-test-id="agent-quality-try-model"
						@change="(selection, source) => source !== 'auto' && emit('pickModel', selection)"
						@select-credential="(provider, id) => emit('selectCredential', provider, id)"
					/>
				</div>
			</div>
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

// A subtle card under now: no shadow, a quiet fill, and one line of plain words.
// The running check, with its pause control under it.
.checking {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--3xs);

	> :first-child {
		align-self: stretch;
	}
}

.checkPause {
	align-self: flex-end;
}

.note {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border-width) solid var(--border-color--subtle);
	border-radius: calc(var(--radius) + var(--spacing--5xs));
	background-color: var(--background--subtle);
}

.noteLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--xl);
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

.tryAnchor {
	position: relative;
	display: inline-flex;
}

// Invisible and out of the layout. The menu is as wide as this trigger, so the trigger itself gets
// the width, enough for long model names.
.tryPicker {
	position: absolute;
	inset: 0 auto 0 0;
	opacity: 0;
	pointer-events: none;

	:global(button) {
		min-width: 28rem;
	}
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
