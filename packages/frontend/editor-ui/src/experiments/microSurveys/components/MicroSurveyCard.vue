<!-- Micro survey card: a short in-app question shown after a user action. -->
<!-- The PostHog flag `micro_surveys` defines the questions. See ../microSurveys.config.ts -->
<!-- One ask per screen: score, then written feedback, then (with a booking link) a call offer. -->
<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { N8nButton, N8nIconButton, N8nInput, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { MICRO_SURVEY_FEEDBACK_MAX_LENGTH, PRIVACY_POLICY_URL } from '../microSurveys.config';
import { useMicroSurveysStore } from '../microSurveys.store';

const i18n = useI18n();
const store = useMicroSurveysStore();

const survey = computed(() => store.activeSurvey);
const scores = computed(() =>
	survey.value ? Array.from({ length: survey.value.scale }, (_, index) => index + 1) : [],
);
const isNudge = computed(() => store.stage === 'nudge');
const canOptOut = computed(
	() => store.stage === 'question' || store.stage === 'follow_up' || store.stage === 'booking',
);
const heading = computed(() => {
	const current = survey.value;
	if (!current) return '';
	if (store.stage === 'question') return current.question;
	if (store.stage === 'follow_up' && current.followUp) return current.followUp.message;
	if (store.stage === 'booking') {
		return current.followUp?.bookingMessage ?? i18n.baseText('microSurvey.booking.title');
	}
	if (store.stage === 'opted_out') return i18n.baseText('microSurvey.optedOut');
	return i18n.baseText('microSurvey.thanks');
});

const feedback = ref('');
watch(survey, () => {
	feedback.value = '';
});

// Each screen replaces the control that had focus, so move focus to the first
// control of the new screen. Keyboard users keep their place. The small prompt never
// takes focus: it appears while the user is working.
const FOCUS_TARGET: Record<string, string> = {
	question: '[data-test-id="micro-survey-score-1"]',
	follow_up: 'textarea',
	booking: '[data-test-id="micro-survey-link"]',
};
const surfaceRef = useTemplateRef<HTMLElement>('surface');
watch(
	() => store.stage,
	async (stage) => {
		if (stage === 'nudge') return;
		await nextTick();
		const selector = FOCUS_TARGET[stage] ?? '[data-test-id="micro-survey-close"]';
		surfaceRef.value?.querySelector<HTMLElement>(selector)?.focus();
	},
);
</script>

<template>
	<section
		v-if="survey"
		ref="surface"
		:class="[$style.surface, isNudge ? $style.nudge : $style.card]"
		data-state="open"
		role="dialog"
		:aria-label="survey.question"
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

			<div v-if="store.stage === 'question'" :class="$style.scale">
				<div
					:class="$style.scores"
					role="group"
					:aria-label="survey.question"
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
				<div v-if="survey.lowLabel || survey.highLabel" :class="$style.labels">
					<N8nText size="small" color="text-light">{{ survey.lowLabel }}</N8nText>
					<N8nText size="small" color="text-light">{{ survey.highLabel }}</N8nText>
				</div>
			</div>

			<template v-else-if="store.stage === 'follow_up' && survey.followUp">
				<N8nInput
					v-model="feedback"
					type="textarea"
					:rows="3"
					:maxlength="MICRO_SURVEY_FEEDBACK_MAX_LENGTH"
					:placeholder="
						survey.followUp.feedbackPlaceholder ?? i18n.baseText('microSurvey.feedback.placeholder')
					"
					data-test-id="micro-survey-feedback"
				/>
			</template>

			<template v-else-if="store.stage === 'booking' && survey.followUp">
				<N8nText
					tag="p"
					size="small"
					color="text-light"
					:class="$style.notice"
					data-test-id="micro-survey-booking-notice"
				>
					{{ i18n.baseText('microSurvey.booking.notice') }}
				</N8nText>
			</template>

			<!-- One bottom row: secondary links on the left, the screen's one action on the right. -->
			<div v-if="canOptOut" :class="$style.footer">
				<div :class="$style.footerLinks">
					<button
						type="button"
						:class="$style.footerLink"
						data-test-id="micro-survey-opt-out"
						@click="store.optOut"
					>
						{{ i18n.baseText('microSurvey.optOut') }}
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
				<N8nButton
					v-if="store.stage === 'follow_up'"
					variant="solid"
					size="small"
					:label="i18n.baseText('microSurvey.feedback.send')"
					:disabled="!feedback.trim()"
					data-test-id="micro-survey-send"
					@click="store.sendFeedback(feedback)"
				/>
				<N8nButton
					v-else-if="store.stage === 'booking' && survey.followUp"
					variant="solid"
					size="small"
					icon="external-link"
					:label="survey.followUp.linkLabel ?? i18n.baseText('microSurvey.booking.defaultLabel')"
					data-test-id="micro-survey-link"
					@click="store.openBooking"
				/>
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
	bottom: var(--spacing--2xl);
	right: var(--spacing--md);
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
.notice {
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
	// When the action does not fit beside the links, it moves above them. The links
	// always stay on the last line.
	flex-wrap: wrap-reverse;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs) var(--spacing--sm);

	> :last-child:not(:first-child) {
		margin-left: auto;
	}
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
	color: var(--text-color--subtle);
	text-decoration: underline;
	text-underline-offset: var(--spacing--5xs);
	cursor: pointer;

	&:hover {
		color: var(--text-color);
	}

	@include focus.focus-visible-ring;
}
</style>
