<script setup lang="ts">
/**
 * The top of the Quality tab: one table of models on the examples.
 *
 * 1. Now, the model of the agent. Without examples, a line across its metrics says how to get
 *    one, with "Test the agent".
 * 2. The models that beat now, with a "Better" tag (the parent orders the rows).
 * 3. The other models that the builder tested, also the worse ones, until the builder removes them.
 * 4. "Try a new model", the last row. It adds a pending row whose first cell is the model picker,
 *    open in place. A pick starts the test. A close without a pick removes the row.
 *
 * A scheduled check that still runs shows its run tile under the table.
 */
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue';

import AgentModelSelector from '@/features/agents/components/AgentModelSelector.vue';
import AgentQualityCheckedModels from '@/features/agents/components/quality/AgentQualityCheckedModels.vue';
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
import { SHOW_CHECKED_MODELS_PREVIEW } from '@/features/agents/utils/quality-checked-models';
import type { ImproveSlotState } from '@/features/agents/utils/quality-landing';

export interface CheckRun {
	phase: AgentRunPhase;
	lines: AgentRunLineData[];
	focusLineId?: string;
	startedAt?: number;
}

const props = defineProps<{
	/** All rows, in order: now, the better models, then the other tested models. */
	rows: ModelTableRow[];
	state: ImproveSlotState;
	/** The run tile of the check, when `state` is `checking`. */
	checkRun?: CheckRun;
	selectedId: string;
	projectId: string;
	/** The models you can still try, for the model selector. */
	tryModels: AgentModelsByProvider;
	tryCredentials: AgentCredentialsByProvider | null;
	modelsLoading: boolean;
}>();

const emit = defineEmits<{
	select: [id: string];
	open: [id: string];
	remove: [id: string];
	apply: [];
	undo: [];
	retry: [id: string];
	pickModel: [selection: AgentModelSelection];
	selectCredential: [provider: AgentModelProvider, credentialId: string | null];
	testAgent: [];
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

/** No examples: you cannot try a model yet. The reason shows on the add row. */
const tryDisabled = computed(() => props.state === 'few');

const PENDING_ID = '__pending';
/** The row that "Try a new model" added, until the builder picks a model or closes the picker. */
const pending = ref(false);

const shownRows = computed<ModelTableRow[]>(() =>
	pending.value
		? [...props.rows, { id: PENDING_ID, kind: 'pending', label: '', cells: [] }]
		: props.rows,
);

const addRow = computed(() => ({
	label: i18n.baseText('agentQuality.models.tryAnother'),
	disabledReason: tryDisabled.value ? i18n.baseText('agentQuality.models.tryDisabled') : undefined,
}));

async function addPending() {
	if (tryDisabled.value || pending.value) return;
	pending.value = true;
	await nextTick();
	selector.value?.open();
}

function onPick(selection: AgentModelSelection, source?: 'user' | 'auto') {
	if (source === 'auto') return;
	pending.value = false;
	emit('pickModel', selection);
}

/**
 * The menu closed. Without a pick, the pending row goes away. The menu can close before it reports
 * the pick, so the row waits a moment: removing it at once would unmount the picker first.
 */
function onPickerClose() {
	setTimeout(() => {
		pending.value = false;
	}, 0);
}

function onNoteAction(id: string) {
	if (id === 'now') emit('testAgent');
}
</script>

<template>
	<section
		:class="$style.landing"
		:aria-label="i18n.baseText('agentQuality.models.title')"
		data-test-id="agent-quality-landing"
	>
		<div :class="$style.introRow">
			<N8nText tag="p" step="sm" color="text-light" :class="$style.intro">{{
				i18n.baseText('agentQuality.models.intro')
			}}</N8nText>
			<slot name="intro-action" />
		</div>

		<AgentQualityModelTable
			:rows="shownRows"
			:selected-id="selectedId"
			:radio-name="radioName"
			:table-label="i18n.baseText('agentQuality.models.title')"
			:add-row="addRow"
			show-head
			@select="emit('select', $event)"
			@open="emit('open', $event)"
			@remove="emit('remove', $event)"
			@apply="emit('apply')"
			@undo="emit('undo')"
			@retry="emit('retry', $event)"
			@add="addPending"
			@note-action="onNoteAction"
		>
			<template #picker>
				<div :class="$style.picker" data-test-id="agent-quality-pending-picker">
					<AgentModelSelector
						ref="selector"
						:selected-model="null"
						:credentials="tryCredentials"
						:models-by-provider="tryModels"
						:is-loading="modelsLoading"
						:project-id="projectId"
						data-test-id="agent-quality-try-model"
						@change="onPick"
						@close="onPickerClose"
						@select-credential="(provider, id) => emit('selectCredential', provider, id)"
					/>
				</div>
			</template>
			<template v-if="SHOW_CHECKED_MODELS_PREVIEW" #footer>
				<AgentQualityCheckedModels />
			</template>
		</AgentQualityModelTable>

		<Transition
			:enter-from-class="$style.blockHidden"
			:leave-to-class="$style.blockHidden"
			:enter-active-class="$style.blockEnter"
			:leave-active-class="$style.blockLeave"
		>
			<!-- A scheduled check that still runs: its run tile is the card. -->
			<div
				v-if="state === 'checking'"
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
		</Transition>
	</section>
</template>

<style module lang="scss">
.landing {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	min-width: 0;
}

.introRow {
	display: flex;
	align-items: baseline;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.intro {
	margin: 0;
}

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

// The picker fills the first cell of the pending row. Its menu is as wide as the trigger, so the
// trigger gets enough width for long model names.
.picker {
	width: 100%;
	min-width: 0;

	:global(button) {
		width: 100%;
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
