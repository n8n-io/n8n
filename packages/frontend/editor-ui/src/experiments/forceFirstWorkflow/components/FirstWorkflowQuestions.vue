<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { N8nButton, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNumberKeyChoice } from '../composables/useNumberKeyChoice';
import {
	FORMAT_OPTIONS,
	PROVIDER_OPTIONS,
	SCHEDULE_TIMES,
	formatTime,
	parseTimeInput,
	type ChoiceOption,
	type QuestionAnswer,
	type QuestionId,
} from '../questions';
import type { DigestFormat } from '../workflows/dailyInboxDigest';
import FirstWorkflowFormatPreview from './FirstWorkflowFormatPreview.vue';

interface Choice {
	value: string;
	testId: string;
	label: string;
	description?: string;
	badge?: boolean;
	nodeTypeName?: string;
	format?: DigestFormat;
	selected: boolean;
	answer: QuestionAnswer;
}

const props = defineProps<{
	questionId: QuestionId;
	/** The answers given before, so the question opens on what the user chose. */
	answers: Partial<Record<QuestionId, QuestionAnswer>>;
	canGoBack?: boolean;
}>();

const emit = defineEmits<{ answer: [answer: QuestionAnswer]; back: [] }>();

// The answer shows as chosen for a moment before the next question comes.
const ADVANCE_DELAY_MS = 200;

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();

const group = ref<HTMLElement>();
const heading = ref<HTMLElement>();

// The answer that the user just picked, until the next question replaces this one.
const chosen = ref<QuestionAnswer>();
let advanceTimer: ReturnType<typeof setTimeout> | undefined;

const previousSchedule = computed(() => {
	const answer = props.answers.schedule;
	return answer?.id === 'schedule' ? answer : undefined;
});

const weekdaysOnly = ref(previousSchedule.value?.weekdaysOnly ?? false);

const isPresetTime = (hour: number, minute: number) =>
	SCHEDULE_TIMES.some((preset) => preset.hour === hour && preset.minute === minute);

const customTime = ref(
	previousSchedule.value &&
		!isPresetTime(previousSchedule.value.hour, previousSchedule.value.minute)
		? `${String(previousSchedule.value.hour).padStart(2, '0')}:${String(previousSchedule.value.minute).padStart(2, '0')}`
		: '',
);
const parsedCustomTime = computed(() => parseTimeInput(customTime.value));

const questionTitleKeys: Record<QuestionId, BaseTextKey> = {
	schedule: 'experiments.forceFirstWorkflow.schedule.title',
	provider: 'experiments.forceFirstWorkflow.provider.title',
	format: 'experiments.forceFirstWorkflow.format.title',
};

/** What the user has answered for a question, or what they have just picked. */
const answerOf = (id: QuestionId) => (chosen.value?.id === id ? chosen.value : props.answers[id]);

/** The parts of a choice that every option has. */
const describe = (option: ChoiceOption<string>) => ({
	value: option.value,
	testId: `first-workflow-option-${option.value}`,
	label: i18n.baseText(option.labelKey),
	description: i18n.baseText(option.descriptionKey),
	badge: option.badge === 'popular',
	nodeTypeName: option.nodeTypeName,
});

const choices = computed<Choice[]>(() => {
	switch (props.questionId) {
		case 'provider': {
			const current = answerOf('provider');
			return PROVIDER_OPTIONS.map((option) => ({
				...describe(option),
				selected: current?.id === 'provider' && current.value === option.value,
				answer: { id: 'provider', value: option.value },
			}));
		}
		case 'format': {
			const current = answerOf('format');
			return FORMAT_OPTIONS.map((option) => ({
				...describe(option),
				format: option.value,
				selected: current?.id === 'format' && current.value === option.value,
				answer: { id: 'format', value: option.value },
			}));
		}
		case 'schedule': {
			const current = answerOf('schedule');
			return SCHEDULE_TIMES.map(({ hour, minute }) => ({
				value: `${hour}:${minute}`,
				testId: `first-workflow-time-${hour}-${minute}`,
				label: formatTime(hour, minute),
				selected: current?.id === 'schedule' && current.hour === hour && current.minute === minute,
				answer: { id: 'schedule', hour, minute, weekdaysOnly: weekdaysOnly.value },
			}));
		}
	}
});

function commit(answer: QuestionAnswer) {
	if (chosen.value) return;

	chosen.value = answer;
	const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
	advanceTimer = setTimeout(() => emit('answer', answer), reduceMotion ? 0 : ADVANCE_DELAY_MS);
}

/**
 * Before the user has picked a time, the cadence waits for it. When they come back to a question
 * that has an answer, the change has to count at once, with the time that they chose before.
 */
function chooseRepeat(isWeekdaysOnly: boolean) {
	if (chosen.value || weekdaysOnly.value === isWeekdaysOnly) return;

	weekdaysOnly.value = isWeekdaysOnly;
	const previous = previousSchedule.value;
	if (previous) commit({ ...previous, weekdaysOnly: isWeekdaysOnly });
}

function commitCustomTime() {
	const time = parsedCustomTime.value;
	if (time) commit({ id: 'schedule', ...time, weekdaysOnly: weekdaysOnly.value });
}

useNumberKeyChoice(group, (position) => {
	const choice = choices.value[position];
	if (choice) commit(choice.answer);
});

// The heading takes the focus, so a screen reader announces the new question.
onMounted(() => heading.value?.focus({ preventScroll: true }));
onBeforeUnmount(() => clearTimeout(advanceTimer));
</script>

<template>
	<section :class="$style.card" data-test-id="first-workflow-question">
		<h2 ref="heading" :class="$style.title" tabindex="-1">
			{{ i18n.baseText(questionTitleKeys[questionId]) }}
		</h2>

		<div v-if="questionId === 'schedule'" :class="$style.repeat" role="radiogroup">
			<button
				v-for="option in [false, true]"
				:key="String(option)"
				type="button"
				role="radio"
				:aria-checked="weekdaysOnly === option"
				:class="[$style.pill, weekdaysOnly === option && $style.pillSelected]"
				:data-test-id="`first-workflow-repeat-${option ? 'weekdays' : 'every-day'}`"
				@click="chooseRepeat(option)"
			>
				{{
					i18n.baseText(
						option
							? 'experiments.forceFirstWorkflow.schedule.weekdays'
							: 'experiments.forceFirstWorkflow.schedule.everyDay',
					)
				}}
			</button>
		</div>

		<div
			ref="group"
			:class="$style.options"
			role="group"
			:aria-label="i18n.baseText(questionTitleKeys[questionId])"
		>
			<button
				v-for="(choice, position) in choices"
				:key="choice.value"
				type="button"
				:class="[$style.option, choice.selected && $style.optionSelected]"
				:aria-pressed="choice.selected"
				:aria-keyshortcuts="String(position + 1)"
				:data-test-id="choice.testId"
				@click="commit(choice.answer)"
			>
				<kbd :class="$style.key" aria-hidden="true">{{ position + 1 }}</kbd>
				<FirstWorkflowFormatPreview v-if="choice.format" :format="choice.format" />
				<span v-else-if="choice.nodeTypeName" :class="$style.iconTile" aria-hidden="true">
					<NodeIcon :node-type="nodeTypesStore.getNodeType(choice.nodeTypeName)" :size="24" />
				</span>
				<span :class="$style.optionText">
					<span :class="$style.optionLabel">
						<span>{{ choice.label }}</span>
						<span v-if="choice.badge" :class="$style.badge">
							{{ i18n.baseText('experiments.forceFirstWorkflow.badge.popular') }}
						</span>
					</span>
					<N8nText v-if="choice.description" size="small" color="text-light">
						{{ choice.description }}
					</N8nText>
				</span>
			</button>
		</div>

		<form v-if="questionId === 'schedule'" :class="$style.field" @submit.prevent="commitCustomTime">
			<N8nText tag="label" size="small" for="first-workflow-custom-time">
				{{ i18n.baseText('experiments.forceFirstWorkflow.question.customTime') }}
			</N8nText>
			<div :class="$style.fieldRow">
				<input
					id="first-workflow-custom-time"
					v-model="customTime"
					type="time"
					:class="$style.timeInput"
					data-test-id="first-workflow-custom-time-input"
				/>
				<N8nButton
					v-if="parsedCustomTime"
					type="submit"
					icon="arrow-right"
					icon-only
					size="large"
					:aria-label="i18n.baseText('experiments.forceFirstWorkflow.question.next')"
					data-test-id="first-workflow-custom-time-next"
					data-attr="first-workflow-custom-time-next"
				/>
			</div>
		</form>

		<N8nButton
			v-if="canGoBack"
			variant="ghost"
			:class="$style.back"
			:label="i18n.baseText('experiments.forceFirstWorkflow.back')"
			data-test-id="first-workflow-previous"
			data-attr="first-workflow-previous"
			@click="emit('back')"
		/>
	</section>
</template>

<style lang="scss" module>
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
	color: var(--color--text);
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--light);
}

.title {
	margin: 0;
	font-size: var(--font-size--lg);
	font-weight: var(--font-weight--bold);
	line-height: var(--line-height--md);
}

// The heading takes the focus to announce the question. It needs no ring for that.
.title:focus {
	outline: none;
}

.options,
.repeat {
	display: grid;
	gap: var(--spacing--2xs);
}

.repeat {
	grid-auto-flow: column;
	grid-auto-columns: max-content;
}

.pill {
	padding: var(--spacing--3xs) var(--spacing--xs);
	font-size: var(--font-size--xs);
	color: var(--color--text--shade-1);
	cursor: pointer;
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--full);

	@media (hover: hover) {
		&:hover {
			background: var(--background--hover);
		}
	}
}

.pillSelected,
.pillSelected:hover {
	background: var(--background--active);
	border-color: var(--border-color--stronger);
}

.option {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	min-height: var(--height--lg);
	padding: var(--spacing--3xs) var(--spacing--xs);
	font: inherit;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
	color: var(--color--text);
	text-align: start;
	cursor: pointer;
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--xs);

	@media (hover: hover) {
		&:hover {
			background: var(--background--hover);
			border-color: var(--border-color--strong);
		}
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
		border-color: var(--focus--border-color);
	}
}

.optionSelected,
.optionSelected:hover {
	background: var(--background--active);
	border-color: var(--border-color--stronger);
}

.key {
	display: inline-grid;
	flex: none;
	place-items: center;
	min-width: var(--height--2xs);
	height: var(--height--2xs);
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
	border: var(--border);
	border-radius: var(--radius--3xs);
}

.iconTile {
	display: flex;
	flex: none;
	align-items: center;
	justify-content: center;
	width: 44px;
	height: 44px;
	background: var(--color--background--light-1);
	border-radius: var(--radius);
}

.optionText {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-width: 0;
}

.optionLabel {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.badge {
	flex-shrink: 0;
	padding: 0 var(--spacing--2xs);
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--bold);
	color: var(--color--danger);
	background: var(--color--danger--tint-4);
	border-radius: var(--radius);
}

.field {
	display: grid;
	gap: var(--spacing--3xs);
}

.fieldRow {
	display: flex;
	gap: var(--spacing--2xs);
	align-items: center;
}

.timeInput {
	flex: 1;
	min-width: 0;
	padding: var(--spacing--2xs) var(--spacing--xs);
	font: inherit;
	font-size: var(--font-size--sm);
	color: var(--color--text--shade-1);
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--xs);
}

.back {
	align-self: flex-start;
}

@media (prefers-reduced-motion: no-preference) {
	.options {
		animation: appear var(--duration--snappy) var(--easing--ease-out);
	}
}

@keyframes appear {
	from {
		opacity: 0.6;
	}
}
</style>
