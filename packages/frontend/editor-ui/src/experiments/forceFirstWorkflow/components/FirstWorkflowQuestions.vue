<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { N8nBadge, N8nButton, N8nIcon } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNumberKeyChoice } from '@/experiments/forceFirstWorkflow/composables/useNumberKeyChoice';
import {
	FORMAT_OPTIONS,
	PROVIDER_OPTIONS,
	SCHEDULE_TIMES,
	formatTime,
	type ChoiceOption,
	type QuestionAnswer,
	type QuestionId,
} from '@/experiments/forceFirstWorkflow/questions';
import type { DigestFormat } from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';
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
	/** The question the user answers now. Only it takes the focus and the number keys. */
	active?: boolean;
	/** The answer cannot change, for example while the test runs. */
	locked?: boolean;
}>();

const emit = defineEmits<{
	answer: [answer: QuestionAnswer];
	/** The user chose the cadence, and has not answered the question yet. */
	cadence: [weekdaysOnly: boolean];
	back: [];
}>();

// The answer shows as chosen for a moment before the next question comes.
const ADVANCE_DELAY_MS = 200;

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();

// The number keys work in the whole card, so they also work while the heading has the focus.
const card = ref<HTMLElement>();
const repeatGroup = ref<HTMLElement>();
const heading = ref<HTMLElement>();

// The answer that the user just picked, until the next question replaces this one.
const chosen = ref<QuestionAnswer>();
let advanceTimer: ReturnType<typeof setTimeout> | undefined;

const previousSchedule = computed(() => {
	const answer = props.answers.schedule;
	return answer?.id === 'schedule' ? answer : undefined;
});

// The cadence comes first and has no default. The times show when the user has chosen it.
const weekdaysOnly = ref<boolean | undefined>(previousSchedule.value?.weekdaysOnly);
const showsOptions = computed(
	() => props.questionId !== 'schedule' || weekdaysOnly.value !== undefined,
);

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
				answer: { id: 'schedule', hour, minute, weekdaysOnly: weekdaysOnly.value ?? false },
			}));
		}
	}
});

function commit(answer: QuestionAnswer) {
	if (chosen.value || props.locked) return;

	chosen.value = answer;
	const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
	// The question stays in the chat after the answer, so it lets the user change it again later.
	advanceTimer = setTimeout(
		() => {
			emit('answer', answer);
			chosen.value = undefined;
		},
		reduceMotion ? 0 : ADVANCE_DELAY_MS,
	);
}

/**
 * Before the user has picked a time, the cadence waits for it. When they come back to a question
 * that has an answer, the change has to count at once, with the time that they chose before.
 */
function chooseRepeat(isWeekdaysOnly: boolean) {
	if (props.locked || chosen.value || weekdaysOnly.value === isWeekdaysOnly) return;

	weekdaysOnly.value = isWeekdaysOnly;
	const previous = previousSchedule.value;
	if (previous) commit({ ...previous, weekdaysOnly: isWeekdaysOnly });
	else emit('cadence', isWeekdaysOnly);
}

const repeatOptions = [false, true];

// One of the two pills is in the tab order, like in a radio group: the chosen one, or the first.
const isRepeatTabStop = (option: boolean) =>
	weekdaysOnly.value === undefined ? option === repeatOptions[0] : weekdaysOnly.value === option;

/** The arrow keys move between the pills and choose the one they reach, like in a radio group. */
function onRepeatKeydown(event: KeyboardEvent) {
	const step = (
		{ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>
	)[event.key];
	if (step === undefined || props.locked) return;

	event.preventDefault();
	const current = Math.max(repeatOptions.indexOf(weekdaysOnly.value ?? false), 0);
	const next = repeatOptions[(current + step + repeatOptions.length) % repeatOptions.length];
	chooseRepeat(next);
	void nextTick(() =>
		repeatGroup.value?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(),
	);
}

useNumberKeyChoice(
	card,
	(position) => {
		const choice = choices.value[position];
		if (choice) commit(choice.answer);
	},
	() => props.active && showsOptions.value,
);

// The heading takes the focus, so a screen reader announces the new question.
onMounted(() => {
	if (props.active) heading.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => clearTimeout(advanceTimer));
</script>

<template>
	<section ref="card" :class="$style.card" data-test-id="first-workflow-question">
		<h2 ref="heading" :class="$style.title" tabindex="-1">
			{{ i18n.baseText(questionTitleKeys[questionId]) }}
		</h2>

		<div
			v-if="questionId === 'schedule'"
			ref="repeatGroup"
			:class="$style.repeat"
			role="radiogroup"
			@keydown="onRepeatKeydown"
		>
			<!-- A raw button: a radio of the design system draws a circle, and these are pills. -->
			<button
				v-for="option in repeatOptions"
				:key="String(option)"
				type="button"
				role="radio"
				:aria-checked="weekdaysOnly === option"
				:tabindex="isRepeatTabStop(option) ? 0 : -1"
				:disabled="locked"
				:class="[$style.pill, weekdaysOnly === option && $style.pillSelected]"
				:data-test-id="`first-workflow-repeat-${option ? 'weekdays' : 'every-day'}`"
				@click="chooseRepeat(option)"
			>
				<!-- A second cue besides the border color, so the choice does not rely on color alone. -->
				<N8nIcon v-if="weekdaysOnly === option" icon="check" size="xsmall" />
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
			v-if="showsOptions"
			:class="[$style.options, questionId === 'schedule' && $style.compact]"
			role="group"
			:aria-label="i18n.baseText(questionTitleKeys[questionId])"
		>
			<!-- A raw button: the card holds a preview or icon, a badge and a description that N8nButton cannot hold. -->
			<button
				v-for="(choice, position) in choices"
				:key="choice.value"
				type="button"
				:class="[$style.option, choice.selected && $style.optionSelected]"
				:aria-pressed="choice.selected"
				:aria-keyshortcuts="String(position + 1)"
				:data-test-id="choice.testId"
				:disabled="locked"
				@click="commit(choice.answer)"
			>
				<FirstWorkflowFormatPreview v-if="choice.format" :format="choice.format" />
				<span v-else-if="choice.nodeTypeName" :class="$style.iconTile" aria-hidden="true">
					<NodeIcon :node-type="nodeTypesStore.getNodeType(choice.nodeTypeName)" :size="18" />
				</span>
				<span :class="$style.optionText">
					<span :class="$style.optionLabel">
						<span>{{ choice.label }}</span>
						<N8nBadge v-if="choice.badge" variant="subtle" size="xxsmall">
							{{ i18n.baseText('experiments.forceFirstWorkflow.badge.popular') }}
						</N8nBadge>
					</span>
					<span v-if="choice.description" :class="$style.description">
						{{ choice.description }}
					</span>
				</span>
			</button>
		</div>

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
// Space above each question separates the steps. The question has no panel or line of its own.
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding-top: var(--spacing--md);
	color: var(--text-color--subtle);
}

// The question reads like a chat message, a little heavier.
.title {
	margin: 0;
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--lg);
	color: var(--text-color);
}

// The heading takes the focus to announce the question. It needs no ring for that.
.title:focus {
	outline: none;
}

.options {
	display: grid;
	gap: var(--spacing--4xs);
}

.repeat {
	display: flex;
	gap: var(--spacing--4xs);
}

// One style for every choice: a border shows that it is clickable.
.option,
.pill {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	min-width: 0;
	padding: var(--spacing--2xs) var(--spacing--xs);
	font: inherit;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--md);
	color: var(--text-color--subtle);
	text-align: start;
	cursor: pointer;
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius);
	transition:
		border-color var(--duration--snappy) var(--easing--ease-out),
		opacity var(--duration--snappy) var(--easing--ease-out);

	@media (hover: hover) {
		&:hover {
			border-color: var(--border-color--strong);
		}
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
		border-color: var(--focus--border-color);
	}

	&:disabled {
		cursor: default;
	}
}

.pill {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: var(--spacing--4xs) var(--spacing--xs);
	font-size: var(--font-size--xs);
}

// The chosen answer gets a dark border, so it reads as the answer and not as hover.
.optionSelected,
.optionSelected:hover,
.pillSelected,
.pillSelected:hover {
	border-color: var(--color--primary);
}

// After an answer, the other choices step back. They come back on hover or keyboard focus. The
// repeat choice has a default, so it steps back only after the time is chosen too.
.options:has(.optionSelected) > .option:not(.optionSelected, :hover, :focus-visible),
.card:has(.optionSelected) .repeat > .pill:not(.pillSelected, :hover, :focus-visible) {
	opacity: 0.6;
}

.iconTile {
	display: flex;
	flex: none;
	align-items: center;
	justify-content: center;
	width: var(--height--md);
	height: var(--height--md);
	background: var(--background--subtle);
	border-radius: var(--radius--xs);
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
	font-weight: var(--font-weight--medium);
}

.description {
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--md);
	color: var(--text-color--subtle);
}

// The times are short, so they sit in a row and wrap. They come in under the cadence when it is chosen.
.compact {
	display: flex;
	flex-wrap: wrap;

	@media (prefers-reduced-motion: no-preference) {
		animation: rise var(--duration--base) var(--easing--ease-out) both;
	}

	.option {
		padding: var(--spacing--4xs) var(--spacing--xs);
		font-size: var(--font-size--xs);
		font-variant-numeric: tabular-nums;
	}
}

@media (prefers-reduced-motion: no-preference) {
	.card {
		animation: rise var(--duration--base) var(--easing--ease-out) both;
	}
}

@keyframes rise {
	from {
		opacity: 0;
		transform: translateY(var(--spacing--2xs));
	}
}
</style>
