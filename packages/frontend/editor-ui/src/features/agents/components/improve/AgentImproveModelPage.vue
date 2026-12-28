<script setup lang="ts">
/**
 * The page of one model on the Improve tab: its numbers next to now, and one card per example with
 * the simulated user and the replies of now and of the model side by side. A click on a card opens
 * that test in the test pane, read-only. "Test by hand" opens the test chat to try the model.
 *
 * Only the design demo opens this page for now. Its cards are fixture data, so they have no stored
 * session: the test pane shows the card's conversation in place of a replay.
 */
import { N8nButton, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import type { ModelTableRow } from '@/features/agents/components/improve/AgentImproveModelTable.vue';
import AgentRunTile from '@/features/agents/components/runs/AgentRunTile.vue';
import type {
	AgentRunLineData,
	AgentRunPhase,
} from '@/features/agents/components/runs/agentRunTile.types';
import { formatChatCost, formatChatTime } from '@/features/agents/utils/improve-landing';

/** One example of a model, as a run card. */
export interface ImproveExampleTile {
	id: string;
	title: string;
	phase: AgentRunPhase;
	lines: AgentRunLineData[];
	focusLineId?: string;
	startedAt?: number;
}

const props = defineProps<{
	row: ModelTableRow;
	/** The model of now, for the sentence under the title. */
	nowName: string;
	examples: ImproveExampleTile[];
	/** The example that the test pane shows. */
	openExampleId?: string;
	canApply: boolean;
	/** The user can run the agent: Test by hand shows. */
	canTest: boolean;
	/** Why the test chat cannot open yet, such as setup that is not finished. */
	testDisabledReason?: string;
}>();

const emit = defineEmits<{
	back: [];
	openExample: [id: string];
	apply: [];
	undo: [];
	testByHand: [];
}>();

const i18n = useI18n();

function valueOf(id: 'goals' | 'cost' | 'time'): string {
	const value = props.row.cells.find((cell) => cell.id === id)?.value;
	if (!value) return '';
	if (value.goals) {
		return i18n.baseText('agentImprove.value.goals', {
			interpolate: { reached: String(value.goals.reached), total: String(value.goals.total) },
		});
	}
	if (value.usd !== undefined && value.usd !== null) return formatChatCost(value.usd);
	if (value.ms !== undefined && value.ms !== null) return formatChatTime(value.ms);
	return '';
}

const METRICS = [
	{ id: 'goals', key: 'agentImprove.metric.goals' },
	{ id: 'cost', key: 'agentImprove.metric.cost' },
	{ id: 'time', key: 'agentImprove.metric.time' },
] as const;
</script>

<template>
	<section :class="$style.page" :aria-label="row.label" data-test-id="agent-improve-model-page">
		<N8nButton
			variant="ghost"
			size="small"
			icon="arrow-left"
			:class="$style.back"
			data-test-id="agent-improve-model-page-back"
			@click="emit('back')"
			>{{ i18n.baseText('agentImprove.modelPage.back') }}</N8nButton
		>

		<header :class="$style.header">
			<div :class="$style.heading">
				<span :class="$style.titleLine">
					<N8nText tag="h2" step="lg" bold>{{ row.model ?? row.label }}</N8nText>
					<span v-if="row.tag" :class="$style.tag">{{ row.tag }}</span>
				</span>
				<N8nText step="sm" color="text-light" data-test-id="agent-improve-model-page-summary">{{
					row.applied
						? i18n.baseText('agentImprove.models.applied')
						: (row.summary ??
							i18n.baseText('agentImprove.modelPage.against', { interpolate: { now: nowName } }))
				}}</N8nText>
			</div>
			<div :class="$style.actions">
				<N8nTooltip v-if="canTest" :content="testDisabledReason" :disabled="!testDisabledReason">
					<N8nButton
						variant="outline"
						size="small"
						icon="message-circle"
						:disabled="Boolean(testDisabledReason)"
						data-test-id="agent-improve-test-by-hand"
						@click="emit('testByHand')"
						>{{ i18n.baseText('agentImprove.modelPage.testByHand') }}</N8nButton
					>
				</N8nTooltip>
				<N8nButton
					v-if="canApply && row.applied"
					variant="outline"
					size="small"
					data-test-id="agent-improve-model-page-undo"
					@click="emit('undo')"
					>{{ i18n.baseText('agentImprove.models.undo') }}</N8nButton
				>
				<N8nButton
					v-else-if="canApply"
					variant="solid"
					size="small"
					data-test-id="agent-improve-model-page-apply"
					@click="emit('apply')"
					>{{ i18n.baseText('agentImprove.models.apply') }}</N8nButton
				>
			</div>
		</header>

		<dl :class="$style.stats">
			<div v-for="metric in METRICS" :key="metric.id" :class="$style.stat">
				<dt>
					<N8nText step="2xs" color="text-light">{{ i18n.baseText(metric.key) }}</N8nText>
				</dt>
				<dd>
					<N8nText step="md" bold>{{ valueOf(metric.id) }}</N8nText>
				</dd>
			</div>
		</dl>

		<N8nText tag="h3" step="sm" bold :class="$style.sectionTitle">{{
			i18n.baseText('agentImprove.modelPage.tests', {
				interpolate: { count: String(examples.length) },
			})
		}}</N8nText>
		<N8nText step="xs" color="text-light" :class="$style.sectionHint">{{
			i18n.baseText('agentImprove.modelPage.testsHint')
		}}</N8nText>

		<div :class="$style.columns" aria-hidden="true">
			<N8nText step="2xs" color="text-light">{{ nowName }}</N8nText>
			<N8nText step="2xs" color="text-light">{{ row.model ?? row.label }}</N8nText>
		</div>
		<ul :class="$style.examples" data-test-id="agent-improve-model-examples">
			<li v-for="example in examples" :key="example.id">
				<button
					type="button"
					:class="[$style.example, { [$style.exampleOpen]: example.id === openExampleId }]"
					:aria-pressed="example.id === openExampleId"
					:data-test-id="`agent-improve-example-${example.id}`"
					@click="emit('openExample', example.id)"
				>
					<AgentRunTile
						:title="example.title"
						:phase="example.phase"
						:lines="example.lines"
						:focus-line-id="example.focusLineId"
						:started-at="example.startedAt"
						layout="columns"
						density="compact"
						plain
					/>
				</button>
			</li>
		</ul>
	</section>
</template>

<style module lang="scss">
.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	max-width: 880px;
}

.back {
	align-self: flex-start;
	margin-inline-start: calc(-1 * var(--spacing--2xs));
}

.header {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.heading {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.titleLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.tag {
	padding: 0 var(--spacing--3xs);
	border-radius: var(--radius);
	background: var(--color--secondary--tint-2);
	color: var(--color--secondary--shade-1);
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--xl);
}

.actions {
	display: flex;
	gap: var(--spacing--2xs);
	flex-shrink: 0;
}

.stats {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: var(--spacing--2xs);
	margin: 0;
}

.stat {
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--lg);

	dd {
		margin: 0;
	}
}

.sectionTitle {
	margin-top: var(--spacing--xs);
}

.sectionHint {
	margin-top: calc(-1 * var(--spacing--xs));
}

// The models over the two columns of the cards. It lines up with the card padding.
.columns {
	display: grid;
	grid-template-columns: 1fr 1fr;
	gap: var(--spacing--sm);
	padding-inline: var(--spacing--sm);
	margin-bottom: calc(-1 * var(--spacing--xs));
}

.examples {
	display: grid;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

// The whole card is the button: a click opens the test in the test pane.
.example {
	display: block;
	width: 100%;
	padding: 0;
	border: var(--border-width) var(--border-style) transparent;
	border-radius: var(--radius--lg);
	background: none;
	text-align: start;
	cursor: pointer;

	&:hover {
		border-color: var(--color--foreground);
	}

	&:focus-visible {
		outline: 2px solid var(--color--secondary);
		outline-offset: 2px;
	}
}

.exampleOpen {
	border-color: var(--color--foreground--shade-1);
}
</style>
