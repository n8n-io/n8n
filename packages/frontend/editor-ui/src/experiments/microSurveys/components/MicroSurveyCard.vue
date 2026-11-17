<!-- Micro survey card: a short in-app question shown after a user action. -->
<!-- The PostHog flag `micro_surveys` defines the questions. See ../microSurveys.config.ts -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { N8nButton, N8nIcon, N8nIconButton, N8nInput, N8nText } from '@n8n/design-system';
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
const canOptOut = computed(() => store.stage === 'question' || store.stage === 'follow_up');
const bookingUrl = computed(() =>
	store.stage === 'follow_up' ? survey.value?.followUp?.url : undefined,
);

const feedback = ref('');
watch(survey, () => {
	feedback.value = '';
});
</script>

<template>
	<Transition
		:enter-from-class="$style.hidden"
		:leave-to-class="$style.hidden"
		:enter-active-class="$style.animate"
		:leave-active-class="$style.animate"
	>
		<section
			v-if="survey"
			:class="[$style.card, { [$style.pill]: isNudge }]"
			role="dialog"
			:aria-label="survey.question"
			data-test-id="micro-survey-card"
		>
			<template v-if="isNudge">
				<button
					type="button"
					:class="$style.pillButton"
					data-test-id="micro-survey-nudge"
					@click="store.open"
				>
					<N8nIcon icon="message-circle" size="small" :class="$style.pillIcon" />
					<span>{{ survey.teaser ?? i18n.baseText('microSurvey.nudge.default') }}</span>
				</button>
				<N8nIconButton
					icon="x"
					variant="ghost"
					size="mini"
					:aria-label="i18n.baseText('microSurvey.close')"
					data-test-id="micro-survey-close"
					@click="store.dismiss"
				/>
			</template>

			<template v-else>
				<N8nIconButton
					icon="x"
					variant="ghost"
					size="small"
					:class="$style.close"
					:aria-label="i18n.baseText('microSurvey.close')"
					data-test-id="micro-survey-close"
					@click="store.dismiss"
				/>

				<template v-if="store.stage === 'question'">
					<N8nText tag="p" size="medium" bold :class="$style.question">
						{{ survey.question }}
					</N8nText>
					<div :class="$style.scores" data-test-id="micro-survey-scores">
						<N8nButton
							v-for="score in scores"
							:key="score"
							variant="outline"
							:class="$style.score"
							:label="String(score)"
							:aria-label="String(score)"
							@click="store.respond(score)"
						/>
					</div>
					<div v-if="survey.lowLabel || survey.highLabel" :class="$style.labels">
						<N8nText size="small" color="text-light">{{ survey.lowLabel }}</N8nText>
						<N8nText size="small" color="text-light">{{ survey.highLabel }}</N8nText>
					</div>
				</template>

				<template v-else-if="store.stage === 'follow_up' && survey.followUp">
					<N8nText tag="p" size="medium" bold :class="$style.question">
						{{ survey.followUp.message }}
					</N8nText>
					<N8nInput
						v-model="feedback"
						type="textarea"
						:rows="3"
						:maxlength="MICRO_SURVEY_FEEDBACK_MAX_LENGTH"
						:placeholder="
							survey.followUp.feedbackPlaceholder ??
							i18n.baseText('microSurvey.feedback.placeholder')
						"
						data-test-id="micro-survey-feedback"
					/>
					<div :class="$style.actions">
						<N8nButton
							v-if="bookingUrl"
							variant="outline"
							size="small"
							icon="external-link"
							:label="
								survey.followUp.linkLabel ?? i18n.baseText('microSurvey.booking.defaultLabel')
							"
							data-test-id="micro-survey-link"
							@click="store.openBooking"
						/>
						<N8nButton
							variant="solid"
							size="small"
							:label="i18n.baseText('microSurvey.feedback.send')"
							:disabled="!feedback.trim()"
							data-test-id="micro-survey-send"
							@click="store.sendFeedback(feedback)"
						/>
					</div>
				</template>

				<N8nText
					v-else-if="store.stage === 'opted_out'"
					tag="p"
					size="medium"
					bold
					:class="$style.question"
					data-test-id="micro-survey-opted-out"
				>
					{{ i18n.baseText('microSurvey.optedOut') }}
				</N8nText>

				<N8nText v-else tag="p" size="medium" bold :class="$style.question">
					{{ i18n.baseText('microSurvey.thanks') }}
				</N8nText>

				<div :class="$style.footer">
					<span v-if="bookingUrl" data-test-id="micro-survey-booking-notice">
						{{ i18n.baseText('microSurvey.booking.notice') }}
					</span>
					<button
						v-if="canOptOut"
						type="button"
						:class="$style.textLink"
						data-test-id="micro-survey-opt-out"
						@click="store.optOut"
					>
						{{ i18n.baseText('microSurvey.optOut') }}
					</button>
					<a
						:href="PRIVACY_POLICY_URL"
						target="_blank"
						rel="noopener noreferrer"
						:class="$style.textLink"
						data-test-id="micro-survey-privacy-policy"
					>
						{{ i18n.baseText('microSurvey.privacyPolicy') }}
					</a>
				</div>
			</template>
		</section>
	</Transition>
</template>

<style lang="scss" module>
.card {
	// Bottom right, above the logs bar, so it never covers the canvas Execute button.
	position: fixed;
	bottom: var(--spacing--2xl);
	right: var(--spacing--md);
	z-index: var(--micro-survey--z);
	width: min(360px, calc(100vw - 2 * var(--spacing--md)));
	padding: var(--spacing--sm);
	padding-right: var(--spacing--xl);
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	background: var(--color--background--light-3);
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--sm);
}

// The closed prompt: one line that opens the question on click.
.pill {
	width: auto;
	max-width: min(360px, calc(100vw - 2 * var(--spacing--md)));
	padding: var(--spacing--4xs) var(--spacing--4xs) var(--spacing--4xs) var(--spacing--xs);
	flex-direction: row;
	align-items: center;
	gap: var(--spacing--4xs);
	border-radius: var(--radius--full);
}

.pillButton {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--4xs) 0;
	border: none;
	background: none;
	font-size: var(--font-size--2xs);
	color: var(--color--text);
	text-align: left;
	cursor: pointer;

	&:hover {
		color: var(--color--primary);
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
	}
}

.pillIcon {
	color: var(--color--text--tint-1);
}

.close {
	position: absolute;
	top: var(--spacing--2xs);
	right: var(--spacing--2xs);
}

.question {
	margin: 0;
}

.scores {
	display: flex;
	gap: var(--spacing--2xs);
}

.score {
	flex: 1;
}

.labels {
	display: flex;
	justify-content: space-between;
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}

// One quiet line for the notices and the opt-out.
.footer {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--4xs) var(--spacing--xs);
	font-size: var(--font-size--3xs);
	color: var(--color--text--tint-1);
}

.textLink {
	padding: 0;
	border: none;
	background: none;
	font-size: var(--font-size--3xs);
	color: var(--color--text--tint-1);
	text-decoration: underline;
	cursor: pointer;

	&:hover {
		color: var(--color--text);
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
	}
}

.animate {
	transition:
		opacity var(--duration--base) var(--easing--ease-out),
		transform var(--duration--base) var(--easing--ease-out);

	@media (prefers-reduced-motion: reduce) {
		transition: none;
	}
}

.hidden {
	opacity: 0;
	transform: translateY(var(--spacing--sm));
}
</style>
