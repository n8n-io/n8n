<script setup lang="ts">
/**
 * The page of one model on the Improve tab: its numbers next to now, and one row per example with
 * the goal and the results of now and of the model side by side. A click on a card opens
 * that test in the test pane, read-only. "Test by hand" opens the test chat to try the model.
 *
 * Only the design demo opens this page for now. Its cards are fixture data, so they have no stored
 * session: the test pane shows the card's conversation in place of a replay.
 */
import { N8nButton, N8nIcon, N8nText, N8nTooltip, type IconName } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { ModelTableRow } from '@/features/agents/components/improve/AgentImproveModelTable.vue';
import type {
	AgentRunLineData,
	AgentRunPhase,
} from '@/features/agents/components/runs/agentRunTile.types';
import { verdictOf } from '@/features/agents/components/runs/agentRunTile.utils';
import { formatChatCost, formatChatTime } from '@/features/agents/utils/improve-landing';

/** One example of a model, as a run card. */
export interface ImproveExampleTile {
	id: string;
	title: string;
	phase: AgentRunPhase;
	lines: AgentRunLineData[];
	focusLineId?: string;
	startedAt?: number;
	/** The conversation of the model of the row, for the test pane. */
	conversation?: ImproveExampleConversation;
}

/** One test as one conversation: the first message, the tool step, the reply and the verdict. */
export interface ImproveExampleConversation {
	question: string;
	tool: string;
	reply: string;
	goal: string;
	verdict: 'achieved' | 'not_achieved';
	/** The model that ran it. */
	model: string;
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

/** One result cell of a test row: how one model did. */
interface ResultCell {
	text: string;
	icon: IconName;
	tone: 'success' | 'danger' | 'warning' | 'pending';
}

const VERDICT_ICONS = {
	achieved: { icon: 'circle-check', tone: 'success' },
	not_achieved: { icon: 'circle-x', tone: 'danger' },
	inconclusive: { icon: 'circle-help', tone: 'warning' },
	failed: { icon: 'circle-alert', tone: 'danger' },
} as const satisfies Record<string, { icon: IconName; tone: ResultCell['tone'] }>;

function cellOf(line: AgentRunLineData | undefined): ResultCell {
	const verdict = line ? verdictOf(line) : undefined;
	if (!line || !verdict) {
		return { text: line?.text ?? '', icon: 'hourglass', tone: 'pending' };
	}
	return { text: line.text, ...VERDICT_ICONS[verdict] };
}

/** The rows of the list: the goal, the result of now and of this model, and what changed. */
const rows = computed(() =>
	props.examples.map((example) => {
		const goal = example.lines.find((line) => line.role === 'user')?.text ?? '';
		const [nowLine, modelLine] = example.lines.filter((line) => line.role === 'agent');
		const nowOk = nowLine ? verdictOf(nowLine) === 'achieved' : undefined;
		const modelOk = modelLine ? verdictOf(modelLine) === 'achieved' : undefined;
		const decided = Boolean(nowLine && modelLine && verdictOf(nowLine) && verdictOf(modelLine));
		const change =
			decided && nowOk !== modelOk ? (modelOk ? ('better' as const) : ('worse' as const)) : undefined;
		return { id: example.id, title: example.title, goal, now: cellOf(nowLine), model: cellOf(modelLine), change };
	}),
);

const changed = computed(() => rows.value.filter((test) => test.change));
const unchanged = computed(() => rows.value.filter((test) => !test.change));

function deltaOf(id: 'goals' | 'cost' | 'time') {
	return props.row.cells.find((cell) => cell.id === id);
}

function formatDelta(id: 'goals' | 'cost' | 'time'): string {
	const delta = deltaOf(id)?.delta;
	if (!delta) return '';
	switch (delta.kind) {
		case 'percent':
			return i18n.baseText(
				delta.direction === 'down' ? 'agentImprove.delta.down' : 'agentImprove.delta.up',
				{ interpolate: { percent: String(delta.percent) } },
			);
		case 'goals':
			return i18n.baseText(
				delta.direction === 'fewer' ? 'agentImprove.delta.fewer' : 'agentImprove.delta.more',
				{ interpolate: { count: String(delta.count) } },
			);
		case 'same':
			return i18n.baseText('agentImprove.delta.same');
		default:
			return '';
	}
}

const modelName = computed(() => props.row.model ?? props.row.label);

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
						>{{
							i18n.baseText('agentImprove.modelPage.testByHand', {
								interpolate: { model: modelName },
							})
						}}</N8nButton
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
				<dd :class="$style.statValue">
					<N8nText step="lg" bold color="text-dark" :class="$style.number">{{ valueOf(metric.id) }}</N8nText>
					<N8nText
						v-if="deltaOf(metric.id)?.delta"
						step="xs"
						:class="[$style.number, $style[`tone-${deltaOf(metric.id)?.tone}`]]"
						>{{ formatDelta(metric.id) }}</N8nText
					>
				</dd>
				<N8nText step="2xs" color="text-light">{{
					i18n.baseText('agentImprove.modelPage.vsCurrent', { interpolate: { model: nowName } })
				}}</N8nText>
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

		<div :class="$style.list">
			<div :class="[$style.row, $style.head]" aria-hidden="true">
				<N8nText step="2xs" color="text-light">{{ i18n.baseText('agentImprove.modelPage.col.test') }}</N8nText>
				<N8nText step="2xs" color="text-light">{{ nowName }}</N8nText>
				<N8nText step="2xs" color="text-light">{{ row.model ?? row.label }}</N8nText>
				<span />
			</div>
			<ul :class="$style.examples" data-test-id="agent-improve-model-examples">
				<li v-if="changed.length" :class="$style.group" data-test-id="agent-improve-group-changed">
					<N8nText step="2xs" bold color="text-base">{{
						i18n.baseText('agentImprove.modelPage.changed', { interpolate: { count: String(changed.length) } })
					}}</N8nText>
				</li>
				<li v-for="test in changed" :key="test.id">
					<button
						type="button"
						:class="[$style.row, $style.example, { [$style.exampleOpen]: test.id === openExampleId }]"
						:aria-pressed="test.id === openExampleId"
						:data-test-id="`agent-improve-example-${test.id}`"
						@click="emit('openExample', test.id)"
					>
						<span :class="$style.testCell">
							<N8nText step="sm" color="text-dark" :class="$style.oneLine" :title="test.title">{{ test.title }}</N8nText>
							<N8nText v-if="test.goal" step="xs" color="text-light" :class="$style.oneLine" :title="test.goal">{{
								test.goal
							}}</N8nText>
						</span>
						<span
							v-for="(cell, index) in [test.now, test.model]"
							:key="index"
							:class="$style.result"
							:data-tone="cell.tone"
						>
							<N8nIcon :icon="cell.icon" :size="16" :class="$style.verdict" />
							<span :class="$style.resultText">
								<N8nText step="xs" :color="index === 1 && test.change ? 'text-dark' : 'text-base'" :class="$style.clamp">{{
									cell.text
								}}</N8nText>
								<N8nText
									v-if="index === 1 && test.change"
									step="2xs"
									bold
									:class="$style.change"
									:data-change="test.change"
									:data-test-id="`agent-improve-example-change-${test.id}`"
									>{{ i18n.baseText(`agentImprove.modelPage.${test.change}`) }}</N8nText
								>
							</span>
						</span>
						<N8nIcon icon="chevron-right" :size="16" :class="$style.chevron" />
					</button>
				</li>
				<li v-if="unchanged.length" :class="$style.group" data-test-id="agent-improve-group-unchanged">
					<N8nText step="2xs" bold color="text-base">{{
						i18n.baseText('agentImprove.modelPage.unchanged', { interpolate: { count: String(unchanged.length) } })
					}}</N8nText>
				</li>
				<li v-for="test in unchanged" :key="test.id">
					<button
						type="button"
						:class="[$style.row, $style.example, { [$style.exampleOpen]: test.id === openExampleId }]"
						:aria-pressed="test.id === openExampleId"
						:data-test-id="`agent-improve-example-${test.id}`"
						@click="emit('openExample', test.id)"
					>
						<span :class="$style.testCell">
							<N8nText step="sm" color="text-dark" :class="$style.oneLine" :title="test.title">{{ test.title }}</N8nText>
							<N8nText v-if="test.goal" step="xs" color="text-light" :class="$style.oneLine" :title="test.goal">{{
								test.goal
							}}</N8nText>
						</span>
						<span
							v-for="(cell, index) in [test.now, test.model]"
							:key="index"
							:class="$style.result"
							:data-tone="cell.tone"
						>
							<N8nIcon :icon="cell.icon" :size="16" :class="$style.verdict" />
							<span :class="$style.resultText">
								<N8nText step="xs" :color="index === 1 && test.change ? 'text-dark' : 'text-base'" :class="$style.clamp">{{
									cell.text
								}}</N8nText>
								<N8nText
									v-if="index === 1 && test.change"
									step="2xs"
									bold
									:class="$style.change"
									:data-change="test.change"
									:data-test-id="`agent-improve-example-change-${test.id}`"
									>{{ i18n.baseText(`agentImprove.modelPage.${test.change}`) }}</N8nText
								>
							</span>
						</span>
						<N8nIcon icon="chevron-right" :size="16" :class="$style.chevron" />
					</button>
				</li>
			</ul>
		</div>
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

.statValue {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
}

.number {
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.tone-better {
	color: var(--text-color--success);
}

.tone-worse {
	color: var(--text-color--danger);
}

.tone-same {
	color: var(--text-color--subtle);
}

.group {
	padding: var(--spacing--2xs) var(--spacing--md);
	background: var(--background--subtle);
}

.stat {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--sm);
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

.list {
	border: var(--border);
	border-radius: var(--radius--lg);
	overflow: hidden;
}

// One grid for the head and every row, so the columns line up.
.row {
	display: grid;
	grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1fr) var(--spacing--sm);
	column-gap: var(--spacing--md);
	align-items: start;
	padding: var(--spacing--sm) var(--spacing--md);
}

.head {
	padding-block: var(--spacing--2xs);
	border-bottom: var(--border);
	background: var(--background--subtle);
}

.examples {
	margin: 0;
	padding: 0;
	list-style: none;

	li + li {
		border-top: var(--border);
	}
}

// The whole row is the button: a click opens the test in the test pane.
.example {
	width: 100%;
	border: none;
	background: none;
	font: inherit;
	text-align: start;
	cursor: pointer;
	transition: background-color var(--duration--snappy) ease;

	&:hover {
		background: var(--background--hover);
	}

	&:hover .chevron,
	&:focus-visible .chevron {
		opacity: 1;
		transform: none;
	}

	&:focus-visible {
		outline: 2px solid var(--color--secondary);
		outline-offset: -2px;
	}
}

.exampleOpen {
	background: var(--background--selected);
	box-shadow: inset 2px 0 0 var(--color--secondary);

	&:hover {
		background: var(--background--selected);
	}

	.chevron {
		opacity: 1;
		transform: none;
	}
}

.testCell,
.resultText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.result {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	min-width: 0;
}

// The icon carries the verdict. It sits on the first line of the text.
.verdict {
	flex: none;
	margin-top: 1px;

	[data-tone='success'] > & {
		color: var(--icon-color--success);
	}

	[data-tone='danger'] > & {
		color: var(--icon-color--danger);
	}

	[data-tone='warning'] > & {
		color: var(--icon-color--warning);
	}

	[data-tone='pending'] > & {
		color: var(--icon-color--subtle);
	}
}

.change {
	&[data-change='better'] {
		color: var(--text-color--success);
	}

	&[data-change='worse'] {
		color: var(--text-color--danger);
	}
}

.clamp {
	display: -webkit-box;
	overflow: hidden;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
}

.oneLine {
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}

.chevron {
	align-self: center;
	color: var(--icon-color--subtle);
	opacity: 0;
	transform: translateX(-2px);
	transition:
		opacity var(--duration--snappy) ease,
		transform var(--duration--snappy) var(--easing--ease-out-quint);
}

@media (prefers-reduced-motion: reduce) {
	.example,
	.chevron {
		transition: none;
	}
}
</style>
