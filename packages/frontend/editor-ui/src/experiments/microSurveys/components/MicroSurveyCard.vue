<!-- Micro survey card: a short in-app survey shown after a user action. -->
<!-- The PostHog flag `micro_surveys` defines the steps. See microSurveys.config.ts -->
<!-- One step per screen: a scale, an open question, a choice, a call offer or a link. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from 'vue';
import {
	N8nButton,
	N8nCard,
	N8nCheckbox,
	N8nIcon,
	N8nIconButton,
	N8nInput,
	N8nText,
} from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { MICRO_SURVEY_TOAST_SETTLE_DURATION } from '@/app/constants/durations';
import {
	MICRO_SURVEY_FEEDBACK_MAX_LENGTH,
	MICRO_SURVEY_OTHER_CHOICE,
	PRIVACY_POLICY_URL,
	type MicroSurveyStep,
} from '@/experiments/microSurveys/microSurveys.config';
import { useMicroSurveysStore } from '@/experiments/microSurveys/stores/microSurveys.store';

const i18n = useI18n();
const store = useMicroSurveysStore();

const survey = computed(() => store.activeSurvey);
const step = computed(() => store.currentStep);

const scores = computed(() => {
	const current = step.value;
	if (current?.type !== 'scale') return [];
	return Array.from(
		{ length: current.scale - current.start + 1 },
		(_, index) => current.start + index,
	);
});

type ChoiceOption = { value: string; label: string };

/** Fisher-Yates shuffle of a copy, so the first option is not picked more often. */
function shuffled<T>(items: T[]): T[] {
	const copy = [...items];
	for (let index = copy.length - 1; index > 0; index--) {
		const other = Math.floor(Math.random() * (index + 1));
		[copy[index], copy[other]] = [copy[other], copy[index]];
	}
	return copy;
}

/** The options of a choice step, in the order to show. "Other" always comes last. */
function choiceOptionsFor(current: MicroSurveyStep | null): ChoiceOption[] {
	if (current?.type !== 'choice') return [];
	const options = current.options.map((option) => ({ value: option, label: option }));
	const ordered = current.shuffle ? shuffled(options) : options;
	return current.other
		? [
				...ordered,
				{ value: MICRO_SURVEY_OTHER_CHOICE, label: i18n.baseText('microSurvey.choice.other') },
			]
		: ordered;
}

// The opt-out stops one sender, so its text says what stops. Other senders, CS
// included, use the general text.
type OptOutText = { button: BaseTextKey; done: BaseTextKey };

const OPT_OUT_TEXT: Partial<Record<string, OptOutText>> = {
	research: { button: 'microSurvey.optOut.research', done: 'microSurvey.optedOut.research' },
};

const DEFAULT_OPT_OUT_TEXT: OptOutText = {
	button: 'microSurvey.optOut',
	done: 'microSurvey.optedOut',
};

const optOutText = computed(() => OPT_OUT_TEXT[survey.value?.sender ?? ''] ?? DEFAULT_OPT_OUT_TEXT);

const heading = computed(() => {
	if (store.stage === 'opted_out') {
		return i18n.baseText(optOutText.value.done);
	}
	if (store.stage === 'thanks' || !step.value) {
		return survey.value?.thanks ?? i18n.baseText('microSurvey.thanks');
	}
	if (step.value.type === 'call') {
		return step.value.question ?? i18n.baseText('microSurvey.call.title');
	}
	return step.value.question;
});

// Call and link steps show only the text the survey sets. Without text, no paragraph.
const linkBody = computed(() =>
	step.value?.type === 'call' || step.value?.type === 'link' ? (step.value.body ?? '') : '',
);

const linkLabel = computed(() => {
	if (step.value?.type === 'call') {
		return step.value.buttonLabel ?? i18n.baseText('microSurvey.call.button');
	}
	if (step.value?.type === 'link') {
		return step.value.buttonLabel ?? i18n.baseText('microSurvey.link.button');
	}
	return '';
});

const answer = ref('');
const answerHintId = useId();
const pickAllHintId = useId();
/** Options picked so far on a choice step that takes several. */
const picked = ref<string[]>([]);
/** True after Send or Next with no answer, until the user answers. */
const showMissingAnswer = ref(false);
const missingAnswerId = useId();
/** Set once per step, so a shuffled order stays the same while the step shows. */
const choiceOptions = ref<ChoiceOption[]>(choiceOptionsFor(step.value));
watch([survey, () => store.stepIndex, () => store.stage], () => {
	answer.value = '';
	picked.value = [];
	showMissingAnswer.value = false;
	choiceOptions.value = choiceOptionsFor(step.value);
});

function togglePick(value: string, checked: boolean) {
	const others = picked.value.filter((choice) => choice !== value);
	picked.value = checked ? [...others, value] : others;
}

// Send and Next stay active. With no answer, a message says what is missing, and
// focus goes to the answer, so keyboard and screen reader users learn it too.
watch([answer, picked], () => (showMissingAnswer.value = false));

function focusAnswer(selector: string) {
	surfaceRef.value?.querySelector<HTMLElement>(selector)?.focus();
}

async function sendText() {
	if (!answer.value.trim()) {
		showMissingAnswer.value = true;
		await nextTick();
		focusAnswer('textarea');
		return;
	}
	store.submitText(answer.value);
}

async function sendPicks() {
	if (picked.value.length === 0) {
		showMissingAnswer.value = true;
		await nextTick();
		focusAnswer('[data-test-id^="micro-survey-choice-"]');
		return;
	}
	store.respondChoice(picked.value);
}

// The browser follows the link, so Cmd/Ctrl-click and middle-click work. The step
// moves on after that, so the link is still on the page when the browser follows it.
function onLinkOpened(event: MouseEvent) {
	if (event.type === 'auxclick' && event.button !== 1) return;
	setTimeout(store.linkOpened, 0);
}

// When the user moves to the next step, focus its first control, so keyboard users
// keep their place. The first step never takes focus: it appears while the user works.
const FOCUS_TARGET = {
	scale: '[data-test-id^="micro-survey-score-"]',
	text: 'textarea',
	choice: '[data-test-id^="micro-survey-choice-"]',
	call: '[data-test-id="micro-survey-link"]',
	link: '[data-test-id="micro-survey-link"]',
} as const;
const surfaceRef = useTemplateRef<HTMLElement>('surface');
watch(
	[() => survey.value?.id, () => store.stage, () => store.stepIndex],
	async ([surveyId], [previousSurveyId]) => {
		if (!surveyId || surveyId !== previousSurveyId) return;
		await nextTick();
		const selector = step.value
			? FOCUS_TARGET[step.value.type]
			: '[data-test-id="micro-survey-close"]';
		surfaceRef.value?.querySelector<HTMLElement>(selector)?.focus();
	},
);

// When the card closes with focus inside it, focus goes back to where the user was
// before they moved into the card. Otherwise it would fall to the top of the page.
let returnFocusTo: HTMLElement | null = null;

function onFocusIn(event: FocusEvent) {
	store.interact();
	// Each time focus enters from outside, remember the latest place it came from.
	const from = event.relatedTarget;
	if (from instanceof HTMLElement && !surfaceRef.value?.contains(from)) {
		returnFocusTo = from;
	}
}

watch(survey, async (current, previous) => {
	if (current === previous) return;
	const hadFocus = surfaceRef.value?.contains(document.activeElement) ?? false;
	const target = returnFocusTo;
	returnFocusTo = null;
	if (current || !hadFocus || !target?.isConnected) return;
	await nextTick();
	target.focus();
});

// Element Plus class names of n8n's toasts, in one place: a rename breaks only these.
const TOAST = 'body > .el-notification';
const TOAST_IN_RIGHT_CORNER = '.el-notification.right';

// n8n's other messages (toasts) use the same corner. The survey sits above them,
// so neither hides the other. A survey never starts while an error message shows.
const toastsHeight = ref(0);
let toastObserver: MutationObserver | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function measureToasts() {
	const tops = [...document.querySelectorAll<HTMLElement>(TOAST_IN_RIGHT_CORNER)]
		.map((toast) => toast.getBoundingClientRect())
		.filter((rect) => rect.height > 0 && rect.top > window.innerHeight / 2)
		.map((rect) => rect.top);
	toastsHeight.value = tops.length > 0 ? window.innerHeight - Math.min(...tops) : 0;
}

function onToastsChange() {
	measureToasts();
	// Toasts slide in and move when another closes, so measure again once they settle.
	if (toastTimer) clearTimeout(toastTimer);
	toastTimer = setTimeout(measureToasts, MICRO_SURVEY_TOAST_SETTLE_DURATION);
}

// Toasts are direct children of the page body, and they move by their inline style.
// So watch only those: the canvas changes styles all the time while the user works.
function watchToasts() {
	for (const toast of document.querySelectorAll(TOAST)) {
		toastObserver?.observe(toast, { attributes: true, attributeFilter: ['style'] });
	}
}

function stopWatchingToasts() {
	toastObserver?.disconnect();
	toastObserver = undefined;
	if (toastTimer) clearTimeout(toastTimer);
	window.removeEventListener('resize', onToastsChange);
}

watch(
	survey,
	(current) => {
		stopWatchingToasts();
		if (!current) return;
		toastObserver = new MutationObserver((mutations) => {
			if (mutations.some((mutation) => mutation.type === 'childList')) watchToasts();
			onToastsChange();
		});
		toastObserver.observe(document.body, { childList: true });
		watchToasts();
		window.addEventListener('resize', onToastsChange);
		measureToasts();
	},
	{ immediate: true },
);
onBeforeUnmount(stopWatchingToasts);

const surfaceStyle = computed(() =>
	toastsHeight.value > 0 ? { '--micro-survey--toasts-height': `${toastsHeight.value}px` } : {},
);
</script>

<template>
	<div
		v-if="survey"
		ref="surface"
		:class="$style.surface"
		:style="surfaceStyle"
		role="dialog"
		:aria-label="heading"
		data-test-id="micro-survey-card"
		@pointerdown="store.interact"
		@focusin="onFocusIn"
	>
		<N8nCard :class="$style.card">
			<template #header>
				<div :class="$style.header">
					<N8nText
						tag="p"
						step="sm"
						bold
						:class="$style.heading"
						:data-test-id="store.stage === 'opted_out' ? 'micro-survey-opted-out' : undefined"
					>
						{{ heading }}
					</N8nText>
					<N8nIconButton
						icon="x"
						variant="ghost"
						size="small"
						:class="$style.close"
						:aria-label="i18n.baseText('microSurvey.close')"
						data-test-id="micro-survey-close"
						data-attr="micro-survey-close"
						@click="store.dismiss"
					/>
				</div>
			</template>

			<div v-if="step" :class="$style.step">
				<div v-if="step?.type === 'scale'" :class="$style.scale">
					<div
						:class="$style.scores"
						role="group"
						:aria-label="step.question"
						data-test-id="micro-survey-scores"
					>
						<N8nButton
							v-for="score in scores"
							:key="score"
							variant="outline"
							size="small"
							:class="$style.score"
							:label="String(score)"
							:data-test-id="`micro-survey-score-${score}`"
							data-attr="micro-survey-score"
							@click="store.respond(score)"
						/>
					</div>
					<div v-if="step.lowLabel || step.highLabel" :class="$style.labels">
						<N8nText step="2xs" color="text-base">{{ step.lowLabel }}</N8nText>
						<N8nText step="2xs" color="text-base">{{ step.highLabel }}</N8nText>
					</div>
				</div>

				<template v-else-if="step?.type === 'text'">
					<N8nInput
						v-model="answer"
						type="textarea"
						:rows="3"
						:maxlength="MICRO_SURVEY_FEEDBACK_MAX_LENGTH"
						:placeholder="step.placeholder ?? i18n.baseText('microSurvey.text.placeholder')"
						:class="$style.answer"
						:aria-invalid="showMissingAnswer || undefined"
						:aria-describedby="
							showMissingAnswer ? `${missingAnswerId} ${answerHintId}` : answerHintId
						"
						data-test-id="micro-survey-feedback"
					/>
					<!-- Answers go to analytics as typed, so ask for no personal data. -->
					<N8nText
						:id="answerHintId"
						tag="p"
						step="2xs"
						color="text-light"
						:class="$style.hint"
						data-test-id="micro-survey-feedback-hint"
					>
						{{ i18n.baseText('microSurvey.text.hint') }}
					</N8nText>
					<N8nText
						v-if="showMissingAnswer"
						:id="missingAnswerId"
						tag="p"
						step="2xs"
						color="danger"
						:class="$style.missing"
						data-test-id="micro-survey-missing-answer"
					>
						{{ i18n.baseText('microSurvey.text.missing') }}
					</N8nText>
					<div :class="$style.actions">
						<N8nButton
							v-if="!step.required"
							variant="ghost"
							size="small"
							:label="i18n.baseText('microSurvey.skip')"
							data-test-id="micro-survey-skip"
							data-attr="micro-survey-skip"
							@click="store.skipStep"
						/>
						<N8nButton
							variant="solid"
							size="small"
							:label="
								store.isLastStep ? i18n.baseText('microSurvey.send') : i18n.baseText('generic.next')
							"
							data-test-id="micro-survey-send"
							data-attr="micro-survey-send"
							@click="sendText"
						/>
					</div>
				</template>

				<template v-else-if="step?.type === 'choice'">
					<!-- One pick answers and moves on. Several picks need a button to move on. -->
					<div
						v-if="!step.multiple"
						:class="$style.choices"
						role="group"
						:aria-label="step.question"
					>
						<N8nButton
							v-for="(option, index) in choiceOptions"
							:key="option.value"
							variant="outline"
							size="small"
							:class="$style.choice"
							:label="option.label"
							:data-test-id="`micro-survey-choice-${index}`"
							data-attr="micro-survey-choice"
							@click="store.respondChoice([option.value])"
						/>
					</div>
					<template v-else>
						<N8nText :id="pickAllHintId" step="2xs" color="text-light" :class="$style.choiceHint">
							{{ i18n.baseText('microSurvey.choice.pickAll') }}
						</N8nText>
						<div
							:class="$style.choices"
							role="group"
							:aria-label="step.question"
							:aria-describedby="
								showMissingAnswer ? `${missingAnswerId} ${pickAllHintId}` : pickAllHintId
							"
						>
							<N8nCheckbox
								v-for="(option, index) in choiceOptions"
								:key="option.value"
								:model-value="picked.includes(option.value)"
								:label="option.label"
								:data-test-id="`micro-survey-choice-${index}`"
								data-attr="micro-survey-choice"
								@update:model-value="togglePick(option.value, $event)"
							/>
						</div>
						<N8nText
							v-if="showMissingAnswer"
							:id="missingAnswerId"
							tag="p"
							step="2xs"
							color="danger"
							:class="$style.missing"
							data-test-id="micro-survey-missing-answer"
						>
							{{ i18n.baseText('microSurvey.choice.missing') }}
						</N8nText>
					</template>
					<div v-if="step.multiple || !step.required" :class="$style.actions">
						<N8nButton
							v-if="!step.required"
							variant="ghost"
							size="small"
							:label="i18n.baseText('microSurvey.skip')"
							data-test-id="micro-survey-skip"
							data-attr="micro-survey-skip"
							@click="store.skipStep"
						/>
						<N8nButton
							v-if="step.multiple"
							variant="solid"
							size="small"
							:label="
								store.isLastStep ? i18n.baseText('microSurvey.send') : i18n.baseText('generic.next')
							"
							data-test-id="micro-survey-send"
							data-attr="micro-survey-send"
							@click="sendPicks"
						/>
					</div>
				</template>

				<template v-else-if="step?.type === 'call' || step?.type === 'link'">
					<N8nText
						v-if="linkBody"
						tag="p"
						step="2xs"
						color="text-base"
						:class="$style.body"
						data-test-id="micro-survey-call-body"
					>
						{{ linkBody }}
					</N8nText>
					<div :class="$style.actions">
						<N8nButton
							variant="solid"
							size="small"
							:href="step.url"
							target="_blank"
							data-test-id="micro-survey-link"
							data-attr="micro-survey-link"
							@click="onLinkOpened"
							@auxclick="onLinkOpened"
						>
							{{ linkLabel }}
							<N8nIcon icon="external-link" size="small" />
						</N8nButton>
					</div>
				</template>
			</div>

			<!-- The legend: only secondary links, at the two ends of the last row. Plain
				elements, because N8nButton and N8nLink have no size this small and quiet. -->
			<template v-if="step" #footer>
				<div :class="$style.footer">
					<button
						type="button"
						:class="$style.footerLink"
						data-test-id="micro-survey-opt-out"
						data-attr="micro-survey-opt-out"
						@click="store.optOut"
					>
						{{ i18n.baseText(optOutText.button) }}
					</button>
					<a
						:href="PRIVACY_POLICY_URL"
						target="_blank"
						rel="noopener noreferrer"
						:class="$style.footerLink"
						data-test-id="micro-survey-privacy-policy"
						data-attr="micro-survey-privacy-policy"
					>
						{{ i18n.baseText('microSurvey.privacyPolicy') }}
					</a>
				</div>
			</template>
		</N8nCard>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/motion';

// N8nCard draws the card. This wrapper only places it as a floating layer in the corner.
.surface {
	// Appears the way design system popovers do, growing from the bottom right corner.
	--animation--popover-in--translate-y: var(--spacing--5xs);

	// Bottom right, above the logs bar, so it never covers the canvas Execute button.
	--micro-survey--bottom: max(
		var(--spacing--2xl),
		calc(var(--micro-survey--toasts-height, 0px) + var(--spacing--xs))
	);

	position: fixed;
	z-index: var(--micro-survey--z);
	bottom: var(--micro-survey--bottom);
	right: var(--spacing--md);
	// The width of n8n's toasts, so both line up in the same corner. No size token has it.
	width: min(330px, calc(100vw - 2 * var(--spacing--md)));
	transform-origin: right bottom;
	transition: bottom var(--duration--snappy) var(--easing--ease-out);

	@include motion.popover-in;
}

// A long survey, a high zoom or toasts below can make the card taller than the
// space above it. Then the card scrolls, and its top stays on the screen.
.card {
	max-height: calc(100dvh - var(--micro-survey--bottom) - var(--spacing--md));
	overflow-y: auto;
	overscroll-behavior: contain;
	align-items: flex-start;
}

// The heading row stays at the top while the card scrolls, so the close button is
// always visible. It covers the card padding above it, so nothing shows through.
.card :has(> .header) {
	position: sticky;
	top: 0;
	z-index: 1;
	margin-top: calc(-1 * var(--card--padding, var(--spacing--sm)));
	padding-top: var(--card--padding, var(--spacing--sm));
	background-color: var(--background--surface);
}

.header {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	width: 100%;
}

.step {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	margin-top: var(--spacing--xs);
}

.heading,
.body,
.hint,
.missing {
	margin: 0;
}

// Sits close under the answer box, so it reads as part of it.
.hint {
	margin-top: calc(-1 * var(--spacing--3xs));
}

.heading {
	flex: 1;
}

// Pulls the 28px button out by its 8px icon inset, so the icon lines up with the
// content edge and centers on the first line of the heading. The icon uses the same
// lighter grey as the close icon of n8n's toasts.
.header .close {
	--button--color: var(--text-color--subtler);

	flex-shrink: 0;
	margin: calc(-1 * var(--spacing--4xs)) calc(-1 * var(--spacing--2xs))
		calc(-1 * var(--spacing--4xs)) 0;
}

.scale {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.scores {
	display: flex;
	gap: var(--spacing--4xs);
}

// Equal-width buttons. No side padding, so a 10-point scale still fits. Two classes,
// so this wins over the button's own size class.
.scores .score {
	--button--padding: 0;

	flex: 1;
	min-width: 0;
}

.labels {
	display: flex;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

// A fixed box: long answers scroll instead of making the card grow.
.answer textarea {
	resize: none;
	overflow-y: auto;
}

// One option per row, full width, so long options stay readable.
.choices {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.choices .choice {
	justify-content: flex-start;
	width: 100%;
}

.choiceHint {
	margin: calc(-1 * var(--spacing--3xs)) 0 0;
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}

// More room above the legend than between the other parts, so it reads as separate.
.footer {
	display: flex;
	align-items: baseline;
	justify-content: space-between;
	gap: var(--spacing--sm);
	width: 100%;
	margin-top: var(--spacing--md);
	white-space: nowrap;
}

.footerLink {
	padding: 0;
	border: none;
	background: none;
	font-family: inherit;
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--regular);
	line-height: var(--line-height--md);
	color: var(--text-color--subtler);
	text-decoration: underline;
	text-underline-offset: var(--spacing--5xs);
	cursor: pointer;

	&:hover {
		color: var(--text-color);
	}

	@include focus.focus-visible-ring;
}
</style>
