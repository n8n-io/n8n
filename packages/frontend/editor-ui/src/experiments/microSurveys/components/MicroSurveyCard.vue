<!-- Micro survey card: a short in-app survey shown after a user action. -->
<!-- The PostHog flag `micro_surveys` defines the steps. See ../microSurveys.config.ts -->
<!-- One step per screen. A step is a scale, an open question or a call offer. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { N8nButton, N8nIcon, N8nIconButton, N8nInput, N8nText } from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { MICRO_SURVEY_FEEDBACK_MAX_LENGTH, PRIVACY_POLICY_URL } from '../microSurveys.config';
import { useMicroSurveysStore } from '../microSurveys.store';

const i18n = useI18n();
const store = useMicroSurveysStore();

const survey = computed(() => store.activeSurvey);
const step = computed(() => store.currentStep);
const isNudge = computed(() => store.stage === 'nudge');

const scores = computed(() =>
	step.value?.type === 'scale'
		? Array.from({ length: step.value.scale }, (_, index) => index + 1)
		: [],
);

// The opt-out stops one sender, so the confirmation names it.
const OPTED_OUT_TEXT: Partial<Record<string, BaseTextKey>> = {
	research: 'microSurvey.optedOut.research',
	cs: 'microSurvey.optedOut.cs',
};

const heading = computed(() => {
	if (store.stage === 'opted_out') {
		const sender = survey.value?.sender ?? '';
		return i18n.baseText(OPTED_OUT_TEXT[sender] ?? 'microSurvey.optedOut');
	}
	if (store.stage === 'thanks' || !step.value) return i18n.baseText('microSurvey.thanks');
	if (step.value.type === 'call') {
		return step.value.question ?? i18n.baseText('microSurvey.call.title');
	}
	return step.value.question;
});

// The Calendly sentence is always there, so users know where they book before they click.
// A link step (an invite or an announcement) shows only its own text.
const linkBody = computed(() => {
	if (step.value?.type === 'link') return step.value.body ?? '';
	if (step.value?.type !== 'call') return '';
	const body = step.value.body ?? i18n.baseText('microSurvey.call.body');
	return `${body} ${i18n.baseText('microSurvey.call.calendly')}`;
});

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
watch([survey, () => store.stepIndex], () => {
	answer.value = '';
});

// Each step replaces the control that had focus, so move focus to the first
// control of the new step. Keyboard users keep their place. The small prompt never
// takes focus: it appears while the user is working.
const FOCUS_TARGET = {
	scale: '[data-test-id="micro-survey-score-1"]',
	text: 'textarea',
	call: '[data-test-id="micro-survey-link"]',
	link: '[data-test-id="micro-survey-link"]',
} as const;
const surfaceRef = useTemplateRef<HTMLElement>('surface');
watch([() => store.stage, () => store.stepIndex], async () => {
	if (store.stage === 'nudge') return;
	await nextTick();
	const selector = step.value
		? FOCUS_TARGET[step.value.type]
		: '[data-test-id="micro-survey-close"]';
	surfaceRef.value?.querySelector<HTMLElement>(selector)?.focus();
});

// n8n's messages (toasts) use the same corner, and error messages stay until the
// user closes them. The survey sits above them, so neither hides the other.
const toastsHeight = ref(0);
let toastObserver: MutationObserver | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function measureToasts() {
	const tops = [...document.querySelectorAll<HTMLElement>('.el-notification.right')]
		.map((toast) => toast.getBoundingClientRect())
		.filter((rect) => rect.height > 0 && rect.top > window.innerHeight / 2)
		.map((rect) => rect.top);
	toastsHeight.value = tops.length > 0 ? window.innerHeight - Math.min(...tops) : 0;
}

function onToastsChange() {
	measureToasts();
	// Toasts slide in and move when another closes, so measure again once they settle.
	if (toastTimer) clearTimeout(toastTimer);
	toastTimer = setTimeout(measureToasts, 400);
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
		toastObserver = new MutationObserver(onToastsChange);
		toastObserver.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['style', 'class'],
		});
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
	<section
		v-if="survey"
		ref="surface"
		:class="[$style.surface, isNudge ? $style.nudge : $style.card]"
		:style="surfaceStyle"
		data-state="open"
		role="dialog"
		:aria-label="survey.teaser ?? heading"
		data-test-id="micro-survey-card"
	>
		<template v-if="isNudge">
			<N8nButton
				variant="ghost"
				size="small"
				icon="message-circle"
				:label="survey.teaser ?? i18n.baseText('microSurvey.nudge.default')"
				data-test-id="micro-survey-nudge"
				@click="store.open"
			/>
			<N8nIconButton
				icon="x"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText('microSurvey.close')"
				data-test-id="micro-survey-close"
				@click="store.dismiss"
			/>
		</template>

		<template v-else>
			<div :class="$style.header">
				<N8nText
					tag="p"
					size="medium"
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
					@click="store.dismiss"
				/>
			</div>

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
						@click="store.respond(score)"
					/>
				</div>
				<div v-if="step.lowLabel || step.highLabel" :class="$style.labels">
					<N8nText size="small" color="text-light">{{ step.lowLabel }}</N8nText>
					<N8nText size="small" color="text-light">{{ step.highLabel }}</N8nText>
				</div>
			</div>

			<N8nInput
				v-else-if="step?.type === 'text'"
				v-model="answer"
				type="textarea"
				:rows="3"
				:maxlength="MICRO_SURVEY_FEEDBACK_MAX_LENGTH"
				:placeholder="step.placeholder ?? i18n.baseText('microSurvey.text.placeholder')"
				data-test-id="micro-survey-feedback"
			/>

			<N8nText
				v-else-if="linkBody"
				tag="p"
				size="small"
				color="text-base"
				:class="$style.body"
				data-test-id="micro-survey-call-body"
			>
				{{ linkBody }}
			</N8nText>

			<!-- One bottom row: secondary links on the left, the step's actions on the right. -->
			<div v-if="step" :class="$style.footer">
				<div :class="$style.footerLinks">
					<button
						type="button"
						:class="$style.footerLink"
						data-test-id="micro-survey-opt-out"
						@click="store.optOut"
					>
						{{ i18n.baseText('generic.dontShowAgain') }}
					</button>
					<a
						:href="PRIVACY_POLICY_URL"
						target="_blank"
						rel="noopener noreferrer"
						:class="$style.footerLink"
						data-test-id="micro-survey-privacy-policy"
					>
						{{ i18n.baseText('microSurvey.privacyPolicy') }}
					</a>
				</div>

				<div v-if="step.type === 'text'" :class="$style.actions">
					<N8nButton
						v-if="!step.required"
						variant="ghost"
						size="small"
						:label="i18n.baseText('microSurvey.text.skip')"
						data-test-id="micro-survey-skip"
						@click="store.skipStep"
					/>
					<N8nButton
						variant="solid"
						size="small"
						:label="
							store.isLastStep
								? i18n.baseText('microSurvey.text.send')
								: i18n.baseText('generic.next')
						"
						:disabled="!answer.trim()"
						data-test-id="micro-survey-send"
						@click="store.submitText(answer)"
					/>
				</div>

				<N8nButton
					v-else-if="step.type === 'call' || step.type === 'link'"
					variant="solid"
					size="small"
					data-test-id="micro-survey-link"
					@click="store.openBooking"
				>
					{{ linkLabel }}
					<N8nIcon icon="external-link" size="small" />
				</N8nButton>
			</div>
		</template>
	</section>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/popover';

// The design system popover surface: a floating layer over the canvas.
.surface {
	@include popover.popover-surface(var(--micro-survey--z));

	// Grows up from the bottom right corner, where it is anchored.
	--n8n--popover--offset--slide-y: var(--n8n--popover--offset--slide-distance);
	--n8n--popover--offset--origin-x: right;
	--n8n--popover--offset--origin-y: bottom;

	// Bottom right, above the logs bar, so it never covers the canvas Execute button.
	position: fixed;
	bottom: max(
		var(--spacing--2xl),
		calc(var(--micro-survey--toasts-height, 0px) + var(--spacing--xs))
	);
	right: var(--spacing--md);
	transition: bottom var(--duration--snappy) var(--easing--ease-out);
}

// The closed prompt. The text button brings 12px of its own side padding and the
// close button an 8px icon inset, so 0 and 4px of outer padding put both icons 12px
// from the edge.
.nudge {
	--popover-content--radius: var(--radius--full);

	display: flex;
	align-items: center;
	padding: var(--spacing--4xs) var(--spacing--4xs) var(--spacing--4xs) 0;
}

.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	// No size token covers a floating card. 360px fits a 10-point scale and the footer line.
	width: min(360px, calc(100vw - 2 * var(--spacing--md)));
	padding: var(--spacing--sm);
}

.header {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
}

.heading,
.body {
	margin: 0;
}

.heading {
	flex: 1;
}

// Pulls the 28px button out by its 8px icon inset, so the icon lines up with the
// content edge and centers on the first line of the heading.
.close {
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
}

.footer {
	display: flex;
	// When the actions do not fit beside the links, they move above them. The links
	// always stay on the last line.
	flex-wrap: wrap-reverse;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs) var(--spacing--sm);

	> :last-child:not(:first-child) {
		margin-left: auto;
	}
}

.actions {
	display: flex;
	gap: var(--spacing--2xs);
}

// Secondary links: one style for both, so they share a size and a baseline.
.footerLinks {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--sm);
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
