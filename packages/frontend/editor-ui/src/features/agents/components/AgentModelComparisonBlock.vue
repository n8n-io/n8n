<script setup lang="ts">
/**
 * The comparison block, in the same table as the Quality landing: a label column, "Now", and an
 * arrow into "Trying". The model to try is a menu in the column header. The run tiles sit under
 * the table, in the same card.
 *
 * The values stay hidden until every row has finished, so a half-run never reads as a result. Then
 * they fade in, and the decision follows: the parent puts the callout of the verdict in `actions`.
 */
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import AgentModelPicker from '@/features/agents/components/AgentModelPicker.vue';

export interface ComparisonMetric {
	id: string;
	now: string;
	trying: string;
	/** The words after the number, for example "reached the goal". Optional, to keep the row short. */
	caption?: string;
	/** The side with the better value. A tie, or an unknown value, has none. */
	better?: 'now' | 'trying';
}

export interface ComparisonCandidate {
	value: string;
	label: string;
}

const props = withDefaults(
	defineProps<{
		now: string;
		trying: string;
		metrics: ComparisonMetric[];
		/** Every row has finished: show the numbers and the buttons. */
		revealed: boolean;
		/** With more than one candidate, the "Trying" header is a menu that picks one. */
		candidates?: ComparisonCandidate[];
		candidateKey?: string;
		/** A saved result: no decision to make, so no buttons. */
		readOnly?: boolean;
		/** Show the numbers as a table. Off when the run rows show them as totals. */
		table?: boolean;
	}>(),
	{ candidates: () => [], candidateKey: undefined, readOnly: false, table: true },
);

const emit = defineEmits<{ 'update:candidateKey': [value: string] }>();

defineSlots<{ default: () => unknown; actions?: () => unknown }>();

const i18n = useI18n();

const LABEL_KEYS: Record<string, BaseTextKey> = {
	reached: 'agentQuality.landing.metric.goals',
	cost: 'agentQuality.landing.metric.cost',
	time: 'agentQuality.landing.metric.time',
};
const labelOf = (id: string) => (LABEL_KEYS[id] ? i18n.baseText(LABEL_KEYS[id]) : id);

const TRYING_COLOR = { trying: 'success', now: 'danger' } as const;
const tryingColor = (metric: ComparisonMetric) =>
	metric.better ? TRYING_COLOR[metric.better] : 'text-dark';
</script>

<template>
	<section
		:class="$style.block"
		:aria-label="i18n.baseText('agentComparison.block.label')"
		data-test-id="comparison-block"
		:data-revealed="revealed"
	>
		<div
			v-if="table"
			:class="$style.grid"
			role="table"
			:aria-label="i18n.baseText('agentComparison.block.label')"
		>
			<div role="row" :class="$style.row">
				<span role="columnheader" :class="$style.head" />
				<span role="columnheader" :class="$style.head" data-test-id="comparison-block-now">
					<N8nText step="xs" :class="$style.headText">
						<span :class="$style.prefix">{{ i18n.baseText('agentComparison.block.now') }}</span>
						<span :class="$style.model" :title="now">{{ now }}</span>
					</N8nText>
				</span>
				<span
					role="columnheader"
					:class="[$style.head, $style.tryingHead]"
					data-test-id="comparison-block-trying"
				>
					<AgentModelPicker
						:options="
							props.candidates.length ? props.candidates : [{ value: trying, label: trying }]
						"
						:model-value="candidateKey"
						@update:model-value="emit('update:candidateKey', $event)"
					/>
				</span>
			</div>

			<div
				v-for="metric in metrics"
				:key="metric.id"
				role="row"
				:class="$style.row"
				:data-metric="metric.id"
			>
				<span role="rowheader" :class="$style.cell">
					<N8nText step="xs" bold color="text-base">{{ labelOf(metric.id) }}</N8nText>
				</span>
				<span role="cell" :class="$style.cell">
					<N8nText
						step="sm"
						color="text-dark"
						:class="[$style.number, $style.value, { [$style.on]: revealed }]"
						>{{ metric.now }}</N8nText
					>
				</span>
				<span
					role="cell"
					:class="$style.cell"
					:data-better="metric.better === 'trying' || undefined"
				>
					<N8nIcon icon="arrow-right" size="large" :class="$style.arrow" />
					<N8nText
						step="sm"
						:color="tryingColor(metric)"
						:class="[$style.number, $style.value, $style.strong, { [$style.on]: revealed }]"
						>{{ metric.trying }}</N8nText
					>
				</span>
			</div>
		</div>

		<div :class="$style.rows">
			<slot />
		</div>

		<div
			v-if="!readOnly && $slots.actions"
			:class="[$style.reveal, { [$style.on]: revealed }]"
			:aria-hidden="!revealed || undefined"
			data-test-id="comparison-block-actions"
		>
			<div :class="$style.revealInner">
				<footer :class="$style.foot">
					<slot name="actions" />
				</footer>
			</div>
		</div>
	</section>
</template>

<style module lang="scss">
// The width of an arrow and its gap, so "Trying" sits over the values and not over the arrows.
$arrow-inset: calc(1rem + var(--spacing--xs));

.block {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	min-width: 0;
}

// Labels | now | trying, as on the Quality landing.
.grid {
	display: grid;
	grid-template-columns: 7.5rem minmax(0, 1fr) minmax(0, 1fr);
	grid-template-rows: 3rem repeat(3, 3rem);
}

.row {
	display: contents;
}

.head {
	display: flex;
	align-items: center;
	min-width: 0;
}

.tryingHead {
	padding-inline-start: $arrow-inset;
}

.headText {
	display: inline-flex;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.prefix {
	color: var(--text-color--subtle);
}

.model {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: var(--text-color);
	font-weight: var(--font-weight--bold);
}

.cell {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--xs);
	min-width: 0;
	padding-block: var(--spacing--2xs);
	border-top: var(--border);
}

.number {
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.strong {
	font-weight: var(--font-weight--bold);
}

.arrow {
	flex-shrink: 0;
	margin-top: var(--spacing--5xs);
	color: var(--text-color--disabled);
}

// Hidden until every row has finished, then a calm fade.
.value {
	opacity: 0;
	transition: opacity var(--duration--snappy) var(--easing--ease-out);

	&.on {
		opacity: 1;
	}
}

.rows {
	min-width: 0;
}

// Room above for the notch of the callout.
.foot {
	padding-top: var(--spacing--xs);
}

// The buttons open after the values, with a strong ease-in-out.
.reveal {
	display: grid;
	grid-template-rows: 0fr;
	opacity: 0;
	transition:
		grid-template-rows calc(var(--duration--snappy) * 1.6) var(--easing--ease-in-out),
		opacity calc(var(--duration--snappy) * 1.5) var(--easing--ease-out);

	&.on {
		grid-template-rows: 1fr;
		opacity: 1;
		transition-delay: var(--duration--snappy);
	}
}

.revealInner {
	min-height: 0;
	overflow: hidden;
}

@media (prefers-reduced-motion: reduce) {
	.value,
	.reveal {
		transition: opacity var(--duration--snappy) linear;
	}
}
</style>
