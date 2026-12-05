<script setup lang="ts">
/**
 * InstanceAiQuestions.vue
 *
 * Multi-step Q&A wizard for Instance AI. Renders questions with number badge rows
 * (single-select), checkboxes (multi-select), or text inputs based on question type.
 * Supports full keyboard navigation.
 *
 * Adapted from PlanQuestionsMessage.vue for the instance AI confirmation flow.
 */
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import type { InstanceAiQuestion } from '@n8n/api-types';
import { N8nButton, N8nCard, N8nCheckbox, N8nIcon, N8nInput, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { questionDrafts, saveQuestionsDraft } from '@/features/ai/instanceAi/questionDrafts';
import ConfirmationFooter from './ConfirmationFooter.vue';

const OTHER_SENTINEL = '__other__';

/** An option of two lines is a title and a description; the card shows the second line under the first. */
function splitOption(option: string) {
	const [label, ...rest] = option.split('\n');
	return { label, description: rest.join(' ').trim() };
}

export type QuestionItem = InstanceAiQuestion;

export interface QuestionAnswer {
	questionId: string;
	question: string;
	selectedOptions: string[];
	customText?: string;
	skipped?: boolean;
}

interface Props {
	questions: QuestionItem[];
	introMessage?: string;
	disabled?: boolean;
	/** Set it when the host can replace the open card with a new instance. See `questionDrafts`. */
	draftKey?: string;
}

const props = defineProps<Props>();
const i18n = useI18n();

const emit = defineEmits<{
	submit: [answers: QuestionAnswer[]];
}>();

const draft = props.draftKey ? questionDrafts.get(props.draftKey) : undefined;
const currentIndex = ref(draft?.currentIndex ?? 0);
const isSubmitted = ref(false);
const answers = ref<Map<string, QuestionAnswer>>(draft?.answers ?? new Map());
const highlightedIndex = ref(-1);
const selectedIndex = ref<number | null>(null);
const containerRef = ref<HTMLElement | null>(null);

const currentQuestion = computed(() => props.questions[currentIndex.value]);
const isFirstQuestion = computed(() => currentIndex.value === 0);
const isLastQuestion = computed(() => currentIndex.value === props.questions.length - 1);

// Options that follow an earlier answer track the option selected for that question.
const resolvedOptions = computed(() => {
	const q = currentQuestion.value;
	const dependency = q?.optionsByAnswer;
	const picked = dependency
		? answers.value.get(dependency.questionId)?.selectedOptions[0]
		: undefined;
	return (picked === undefined ? undefined : dependency?.options[picked]) ?? q?.options ?? [];
});

// Filter LLM-provided "Other" variants — we render our own "Something else" option
const filteredOptions = computed(() => {
	return resolvedOptions.value.filter((opt) => !opt.toLowerCase().trim().startsWith('other'));
});

const currentAnswer = computed(() => {
	const q = currentQuestion.value;
	return q ? answers.value.get(q.id) : undefined;
});

const hasCustomText = computed(() => !!currentAnswer.value?.customText?.trim());

const hasValidAnswer = computed(() => {
	const answer = currentAnswer.value;
	if (!answer) return false;
	if (answer.skipped) return true;

	const customText = !!answer.customText?.trim();
	const hasSelectedOptions = answer.selectedOptions.length > 0;

	if (currentQuestion.value?.type === 'text') return customText;
	if (answer.selectedOptions.includes(OTHER_SENTINEL)) return customText;
	return hasSelectedOptions || customText;
});

const showSkipButton = computed(() => {
	if (currentQuestion.value?.required) return false;
	if (currentQuestion.value?.type === 'single' && hasCustomText.value) return false;
	return true;
});

const showNextButton = computed(() => {
	if (isLastQuestion.value) return true;
	if (currentQuestion.value?.type === 'single') return hasCustomText.value;
	return true;
});

const isNextEnabled = computed(() => {
	const q = currentQuestion.value;
	if (!q) return false;
	// Blank text is a valid submission — it advances marked as skipped
	if (q.type === 'text') return !q.required || hasCustomText.value;
	if (q.type === 'single') return hasValidAnswer.value;
	if (q.type === 'multi') {
		const answer = currentAnswer.value;
		return (answer?.selectedOptions.length ?? 0) > 0 || hasCustomText.value;
	}
	return false;
});

const nextButtonLabel = computed(() => {
	return isLastQuestion.value
		? i18n.baseText('aiAssistant.builder.planMode.questions.submitButton')
		: i18n.baseText('aiAssistant.builder.planMode.questions.next');
});

// Initialize answer for current question on mount and navigation
watch(
	currentIndex,
	() => {
		const q = currentQuestion.value;
		if (q && !answers.value.has(q.id)) {
			answers.value.set(q.id, {
				questionId: q.id,
				question: q.question,
				selectedOptions: [],
				customText: '',
				skipped: false,
			});
		}
		// A changed earlier answer can remove options this question already had selected.
		const answer = q?.optionsByAnswer ? answers.value.get(q.id) : undefined;
		if (answer) {
			answer.selectedOptions = answer.selectedOptions.filter(
				(option) => option === OTHER_SENTINEL || resolvedOptions.value.includes(option),
			);
		}
		selectedIndex.value = null;
		highlightedIndex.value = currentQuestion.value?.type === 'text' ? -1 : 0;

		void nextTick(() => {
			if (currentQuestion.value?.type === 'text') {
				const textarea = containerRef.value?.querySelector('textarea');
				if (textarea) {
					textarea.focus();
				} else {
					requestAnimationFrame(() => {
						containerRef.value?.querySelector('textarea')?.focus();
					});
				}
			} else {
				containerRef.value?.focus();
			}
		});
	},
	{ immediate: true },
);

function onSingleSelect(option: string) {
	const answer = currentAnswer.value;
	if (!answer) return;
	answer.selectedOptions = [option];
	if (option !== OTHER_SENTINEL) {
		answer.customText = '';
	}
	answer.skipped = false;
}

let advanceTimer: ReturnType<typeof setTimeout> | undefined;

function onSingleSelectAndAdvance(option: string) {
	onSingleSelect(option);
	const idx = filteredOptions.value.indexOf(option);
	selectedIndex.value = idx >= 0 ? idx : null;

	advanceTimer = setTimeout(() => {
		advanceTimer = undefined;
		selectedIndex.value = null;
		goToNextInternal();
	}, 250);
}

onBeforeUnmount(() => {
	// The host can replace the card during the delay. Advance at once, so the answer is kept.
	if (advanceTimer) {
		clearTimeout(advanceTimer);
		goToNextInternal();
	}
	if (!props.draftKey) return;
	if (isSubmitted.value) questionDrafts.delete(props.draftKey);
	else {
		saveQuestionsDraft(props.draftKey, {
			currentIndex: currentIndex.value,
			answers: answers.value,
		});
	}
});

function onMultiToggle(option: string, checked: boolean) {
	const answer = currentAnswer.value;
	if (!answer) return;
	const opts = answer.selectedOptions;
	if (checked && !opts.includes(option)) {
		opts.push(option);
	} else if (!checked) {
		const idx = opts.indexOf(option);
		if (idx > -1) opts.splice(idx, 1);
	}
	answer.skipped = false;
}

function onCustomTextChange(text: string) {
	const answer = currentAnswer.value;
	if (!answer) return;
	answer.customText = text;
	answer.skipped = false;

	if (currentQuestion.value?.type === 'multi') {
		if (text.trim()) {
			if (!answer.selectedOptions.includes(OTHER_SENTINEL)) {
				answer.selectedOptions.push(OTHER_SENTINEL);
			}
		} else {
			const idx = answer.selectedOptions.indexOf(OTHER_SENTINEL);
			if (idx > -1) answer.selectedOptions.splice(idx, 1);
		}
	}

	if (currentQuestion.value?.type === 'single') {
		if (text.trim()) {
			answer.selectedOptions = [OTHER_SENTINEL];
		} else {
			answer.selectedOptions = [];
		}
	}
}

function goToPrevious() {
	if (!isFirstQuestion.value) {
		currentIndex.value--;
	}
}

function goToNextInternal() {
	if (!hasValidAnswer.value) {
		const answer = currentAnswer.value;
		if (answer) answer.skipped = true;
	}

	if (isLastQuestion.value) {
		submitAnswers();
	} else {
		currentIndex.value++;
	}
}

function goToNext() {
	goToNextInternal();
}

function skipQuestion() {
	const answer = currentAnswer.value;
	if (answer) answer.skipped = true;
	goToNextInternal();
}

function goToNextWithoutAnswer() {
	const answer = currentAnswer.value;
	if (answer && !hasValidAnswer.value) {
		answer.skipped = true;
	}
	if (!isLastQuestion.value) {
		currentIndex.value++;
	}
}

function submitAnswers() {
	if (isSubmitted.value) return;
	isSubmitted.value = true;

	const allAnswers = props.questions.map((q) => {
		const answer = answers.value.get(q.id);
		if (!answer) {
			return {
				questionId: q.id,
				question: q.question,
				selectedOptions: [],
				customText: '',
				skipped: true,
			};
		}
		return {
			...answer,
			selectedOptions: answer.selectedOptions.filter((o) => o !== OTHER_SENTINEL),
		};
	});
	emit('submit', allAnswers);
}

// Keyboard navigation

function handleInputEnter(event: KeyboardEvent) {
	if (event.key !== 'Enter' || event.shiftKey) return false;
	event.preventDefault();
	if (hasCustomText.value || isNextEnabled.value) {
		goToNextInternal();
	}
	return true;
}

function handleInputArrow(event: KeyboardEvent) {
	if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
	event.preventDefault();
	containerRef.value?.focus();
	if (event.key === 'ArrowUp') {
		highlightedIndex.value = Math.max(0, highlightedIndex.value - 1);
	}
	return true;
}

function handleArrowNavigation(event: KeyboardEvent, type: string, optionCount: number) {
	if (event.key === 'ArrowUp') {
		event.preventDefault();
		highlightedIndex.value = Math.max(0, highlightedIndex.value - 1);
		scrollHighlightedIntoView();
		return true;
	}
	if (event.key === 'ArrowDown') {
		event.preventDefault();
		const maxIdx = type === 'text' ? 0 : optionCount;
		highlightedIndex.value = Math.min(maxIdx, highlightedIndex.value + 1);
		scrollHighlightedIntoView();
		return true;
	}
	return false;
}

function handleEnterKey(event: KeyboardEvent, type: string, optionCount: number) {
	if (event.key !== 'Enter') return false;
	event.preventDefault();

	if (type === 'single') {
		if (highlightedIndex.value >= 0 && highlightedIndex.value < optionCount) {
			onSingleSelectAndAdvance(filteredOptions.value[highlightedIndex.value]);
		}
	} else if (type === 'multi') {
		if (highlightedIndex.value >= 0 && highlightedIndex.value < optionCount) {
			const option = filteredOptions.value[highlightedIndex.value];
			const answer = currentAnswer.value;
			if (answer) {
				onMultiToggle(option, !answer.selectedOptions.includes(option));
			}
		} else if (isNextEnabled.value) {
			goToNextInternal();
		}
	} else if (type === 'text' && isNextEnabled.value) {
		goToNextInternal();
	}
	return true;
}

function handleNumberShortcut(event: KeyboardEvent, type: string, optionCount: number) {
	if (type !== 'single') return false;
	const num = parseInt(event.key, 10);
	if (num >= 1 && num <= optionCount) {
		event.preventDefault();
		onSingleSelectAndAdvance(filteredOptions.value[num - 1]);
		return true;
	}
	return false;
}

function onKeydown(event: KeyboardEvent) {
	const q = currentQuestion.value;
	if (!q || props.disabled) return;

	const target = event.target as HTMLElement;
	const isInputFocused = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';

	if (isInputFocused) {
		handleInputEnter(event) || handleInputArrow(event);
		return;
	}

	const optionCount = filteredOptions.value.length;
	handleArrowNavigation(event, q.type, optionCount) ||
		handleEnterKey(event, q.type, optionCount) ||
		handleNumberShortcut(event, q.type, optionCount);
}

function scrollHighlightedIntoView() {
	void nextTick(() => {
		const el = containerRef.value?.querySelector(`[data-option-index="${highlightedIndex.value}"]`);
		el?.scrollIntoView({ block: 'nearest' });

		const isSomethingElse = highlightedIndex.value === filteredOptions.value.length;
		if (isSomethingElse) {
			const input = el?.querySelector('input');
			input?.focus();
		}
	});
}

function onOptionMouseEnter(idx: number) {
	highlightedIndex.value = idx;
}
</script>

<template>
	<div :class="$style.wrapper" data-test-id="instance-ai-questions">
		<N8nCard v-if="currentQuestion && currentAnswer" :class="$style.card">
			<div ref="containerRef" :class="$style.container" tabindex="0" @keydown="onKeydown">
				<Transition :name="$style.questionFade" mode="out-in">
					<div :key="currentQuestion.id" :class="$style.question">
						<N8nText tag="p" :bold="true" :class="$style.questionText">
							{{ currentQuestion.question }}
						</N8nText>

						<!-- Single choice (number badge rows) -->
						<div v-if="currentQuestion.type === 'single'" :class="$style.options">
							<button
								v-for="(option, idx) in filteredOptions"
								:key="option"
								:class="[
									$style.optionRow,
									{ [$style.highlighted]: highlightedIndex === idx },
									{ [$style.activeSelected]: selectedIndex === idx },
								]"
								:data-option-index="idx"
								:disabled="disabled"
								type="button"
								tabindex="-1"
								@click="onSingleSelectAndAdvance(option)"
								@mouseenter="onOptionMouseEnter(idx)"
							>
								<span :class="$style.numberBadge">{{ idx + 1 }}</span>
								<span :class="$style.optionText">
									<span :class="$style.optionLabel">{{ splitOption(option).label }}</span>
									<span v-if="splitOption(option).description" :class="$style.optionDescription">
										{{ splitOption(option).description }}
									</span>
								</span>
								<span :class="$style.arrowIndicator">
									<N8nIcon
										:class="$style.arrowIcon"
										icon="arrow-right"
										size="large"
										:stroke-width="2.5"
									/>
								</span>
							</button>

							<div
								:class="[
									$style.somethingElseRow,
									{ [$style.highlighted]: highlightedIndex === filteredOptions.length },
								]"
								:data-option-index="filteredOptions.length"
								@mouseenter="onOptionMouseEnter(filteredOptions.length)"
							>
								<div :class="$style.pencilIconContainer">
									<N8nIcon :class="$style.pencilIcon" icon="pen" size="medium" />
								</div>
								<N8nInput
									:model-value="currentAnswer.customText"
									:disabled="disabled"
									:placeholder="
										currentQuestion.freeTextLabel ??
										i18n.baseText('aiAssistant.builder.planMode.questions.somethingElse')
									"
									size="small"
									:class="$style.somethingElseInput"
									data-test-id="instance-ai-something-else-input"
									@update:model-value="onCustomTextChange"
								/>
							</div>
						</div>

						<!-- Multi choice (checkbox rows) -->
						<div v-else-if="currentQuestion.type === 'multi'" :class="$style.options">
							<label
								v-for="(option, idx) in filteredOptions"
								:key="option"
								:class="[
									$style.checkboxRow,
									{ [$style.highlighted]: highlightedIndex === idx },
									{ [$style.selected]: currentAnswer.selectedOptions.includes(option) },
								]"
								:data-option-index="idx"
								@mouseenter="onOptionMouseEnter(idx)"
							>
								<N8nCheckbox
									:model-value="currentAnswer.selectedOptions.includes(option)"
									:disabled="disabled"
									@update:model-value="(checked: boolean) => onMultiToggle(option, checked)"
								/>
								<span :class="$style.optionText">
									<span :class="$style.optionLabel">{{ splitOption(option).label }}</span>
									<span v-if="splitOption(option).description" :class="$style.optionDescription">
										{{ splitOption(option).description }}
									</span>
								</span>
							</label>

							<div
								:class="[
									$style.somethingElseRowMulti,
									{ [$style.highlighted]: highlightedIndex === filteredOptions.length },
								]"
								:data-option-index="filteredOptions.length"
								@mouseenter="onOptionMouseEnter(filteredOptions.length)"
							>
								<N8nCheckbox
									:model-value="!!currentAnswer.customText?.trim()"
									:disabled="disabled"
									@update:model-value="
										(checked: boolean) => {
											if (!checked) onCustomTextChange('');
										}
									"
								/>
								<N8nInput
									:model-value="currentAnswer.customText"
									:disabled="disabled"
									:placeholder="
										currentQuestion.freeTextLabel ??
										i18n.baseText('aiAssistant.builder.planMode.questions.somethingElse')
									"
									size="small"
									:class="$style.somethingElseInput"
									data-test-id="instance-ai-something-else-input"
									@update:model-value="onCustomTextChange"
								/>
							</div>
						</div>

						<!-- Text input -->
						<N8nInput
							v-else-if="currentQuestion.type === 'text'"
							:class="$style.textareaInput"
							:model-value="currentAnswer.customText"
							type="textarea"
							:autosize="{ minRows: 3, maxRows: 8 }"
							:disabled="disabled"
							:placeholder="
								i18n.baseText('aiAssistant.builder.planMode.questions.clarifyPlaceholder')
							"
							@update:model-value="onCustomTextChange"
						/>
					</div>
				</Transition>

				<!-- Footer -->
				<ConfirmationFooter layout="row-between" bordered>
					<div :class="$style.pagination">
						<N8nButton
							variant="ghost"
							size="medium"
							icon-only
							:disabled="isFirstQuestion"
							data-test-id="instance-ai-questions-back"
							aria-label="Previous question"
							@click="goToPrevious"
						>
							<N8nIcon icon="chevron-left" size="xsmall" />
						</N8nButton>
						<N8nText :class="$style.paginationText" size="small">
							{{ currentIndex + 1 }}
							{{ i18n.baseText('aiAssistant.builder.planMode.questions.paginationOf') }}
							{{ questions.length }}
						</N8nText>
						<N8nButton
							variant="ghost"
							size="medium"
							icon-only
							:disabled="isLastQuestion || (!!currentQuestion.required && !hasValidAnswer)"
							data-test-id="instance-ai-questions-forward"
							aria-label="Next question"
							@click="goToNextWithoutAnswer"
						>
							<N8nIcon icon="chevron-right" size="xsmall" />
						</N8nButton>
					</div>

					<div :class="$style.navigation">
						<N8nButton
							v-if="showSkipButton"
							variant="outline"
							size="medium"
							:disabled="disabled"
							data-test-id="instance-ai-questions-skip"
							@click="skipQuestion"
						>
							{{ i18n.baseText('aiAssistant.builder.planMode.questions.skip') }}
						</N8nButton>

						<N8nButton
							v-if="showNextButton"
							:variant="isNextEnabled ? 'solid' : 'outline'"
							size="medium"
							:disabled="disabled || isSubmitted || !isNextEnabled"
							data-test-id="instance-ai-questions-next"
							@click="goToNext"
						>
							{{ nextButtonLabel }}
						</N8nButton>
					</div>
				</ConfirmationFooter>
			</div>
		</N8nCard>
	</div>
</template>

<style lang="scss" module>
@use '../../shared/styles/question-option-rows' as questionOptions;

.wrapper {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.intro {
	margin: 0;
	padding: var(--spacing--xs) var(--spacing--xs) 0;
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--xl);
	color: var(--text-color--subtler);
}

.card {
	padding: 0;
	border: 0;
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--sm), var(--shadow--outline);
}

.container {
	outline: none;
}

.question {
	padding: var(--spacing--sm) var(--spacing--xs);
}

.questionText {
	margin-bottom: var(--spacing--xs);
}

.options {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.optionRow {
	@include questionOptions.option-button-row;
	@include questionOptions.active-selected;

	&:hover .arrowIndicator,
	&.highlighted .arrowIndicator,
	&.activeSelected .arrowIndicator {
		visibility: visible;
	}
}

.numberBadge {
	@include questionOptions.number-badge;
}

.arrowIndicator {
	margin-left: auto;
	visibility: hidden;
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	display: inline-flex;
	align-items: center;
	justify-content: center;
	border-radius: var(--radius--full);
	background-color: var(--color--primary);
	color: var(--text-color--inverse);
	flex-shrink: 0;
}

.arrowIcon {
	width: var(--spacing--sm);
	height: var(--spacing--sm);
}

.optionLabel {
	@include questionOptions.option-label;
}

.optionText {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.optionDescription {
	color: var(--text-color--subtler);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--regular);
	line-height: var(--line-height--lg);
}

.checkboxRow {
	@include questionOptions.checkbox-row;
}

.somethingElseRow {
	display: flex;
	align-items: center;
	justify-items: space-between;
	padding: var(--spacing--3xs) var(--spacing--2xs);
	border-radius: var(--radius--lg);
	transition: background-color 0.15s ease;
	outline: none;
	border: 0;

	&:hover,
	&.highlighted {
		background-color: light-dark(var(--color--neutral-100), var(--color--neutral-800));
	}

	.somethingElseInput {
		> * {
			box-shadow: none;
			outline: none;
			background-color: transparent;
		}

		input {
			font-size: var(--font-size--sm);

			&::placeholder {
				color: var(--text-color--subtle);
			}
		}
	}
}

.somethingElseRowMulti {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--3xs) var(--spacing--2xs);
	border-radius: var(--radius--lg);
	transition: background-color 0.15s ease;
	outline: none;
	border: 0;

	&:hover,
	&.highlighted {
		background-color: light-dark(var(--color--neutral-100), var(--color--neutral-800));
	}
}

.pencilIconContainer {
	display: flex;
	align-items: center;
	justify-content: center;
	min-width: var(--spacing--lg);
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	border-radius: var(--radius);
	background-color: light-dark(var(--color--neutral-150), var(--color--neutral-850));
}

.pencilIcon {
	color: var(--text-color--subtler);
	flex-shrink: 0;
}

.pagination {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.paginationText {
	color: var(--text-color--subtler);
	user-select: none;
}

.navigation {
	display: flex;
	gap: var(--spacing--2xs);
	min-height: 28px;
}

/* Question fade transition */
.questionFade-enter-active,
.questionFade-leave-active {
	transition: opacity 0.15s ease;
}

.questionFade-enter-from,
.questionFade-leave-to {
	opacity: 0;
}
</style>
