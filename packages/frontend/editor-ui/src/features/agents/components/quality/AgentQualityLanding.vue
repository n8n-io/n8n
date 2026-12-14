<script setup lang="ts">
/**
 * The top of the Improve tab, as separate cards in one column grid:
 *
 * 1. At launch and now.
 * 2. Under now, one of: our suggestion, joined to now by a short dashed line; a check that still
 *    runs; or a subtle note that no model did better, or that there are too few examples.
 * 3. The models the builder tests, under "Testing other models", once there is one.
 * 4. "Try another model", which adds a model to the third card.
 *
 * The rows of all cards are one radio group, so only one row is selected on the page.
 */
import { N8nButton, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, useId, useTemplateRef } from 'vue';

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
	/** At launch and now. */
	baselineRows: ModelTableRow[];
	/** Our suggestion, when `state` is `suggestion`. */
	suggestionRows?: ModelTableRow[];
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
	/** An example stopped reaching its goal: the row of now leads to it. */
	needsYou?: boolean;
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
	openConversation: [];
}>();

const i18n = useI18n();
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
			:needs-you="needsYou"
			@open-conversation="emit('openConversation')"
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
				v-if="state === 'suggestion' && suggestionRows?.length"
				key="suggestion"
				:class="$style.suggestion"
				data-test-id="agent-quality-suggestion"
			>
				<span :class="$style.connector" aria-hidden="true" />
				<AgentQualityModelTable
					:rows="suggestionRows"
					:selected-id="selectedId"
					:radio-name="radioName"
					:table-label="i18n.baseText('agentQuality.models.role.suggestion')"
					tone="suggestion"
					@select="emit('select', $event)"
					@open="emit('open', $event)"
					@apply="emit('apply')"
					@undo="emit('undo')"
				/>
			</div>

			<!-- A check that still runs: its run tile is the card, with no line to now yet. -->
			<div
				v-else-if="state === 'checking'"
				key="checking"
				role="status"
				data-test-id="agent-quality-checking"
			>
				<AgentRunTile
					v-if="checkRun"
					:title="i18n.baseText('agentQuality.models.note.checking')"
					:phase="checkRun.phase"
					:lines="checkRun.lines"
					:focus-line-id="checkRun.focusLineId"
					:started-at="checkRun.startedAt"
				/>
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
