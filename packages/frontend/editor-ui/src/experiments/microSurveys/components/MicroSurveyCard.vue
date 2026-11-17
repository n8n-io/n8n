<!-- Micro survey card: a short in-app question shown after a user action. -->
<!-- The PostHog flag `micro_surveys` defines the questions. See ../microSurveys.config.ts -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
	N8nButton,
	N8nCard,
	N8nIconButton,
	N8nInput,
	N8nLink,
	N8nSegmentControl,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { MICRO_SURVEY_FEEDBACK_MAX_LENGTH, PRIVACY_POLICY_URL } from '../microSurveys.config';
import { useMicroSurveysStore } from '../microSurveys.store';

const i18n = useI18n();
const store = useMicroSurveysStore();

const survey = computed(() => store.activeSurvey);
const scoreOptions = computed(() =>
	survey.value
		? Array.from({ length: survey.value.scale }, (_, index) => ({
				label: String(index + 1),
				value: String(index + 1),
			}))
		: [],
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

function onScore(value: string | boolean) {
	const score = Number(value);
	if (Number.isInteger(score)) store.respond(score);
}
</script>

<template>
	<section
		v-if="survey"
		:class="[$style.surface, { [$style.nudge]: isNudge }]"
		role="dialog"
		:aria-label="survey.question"
		data-test-id="micro-survey-card"
	>
		<N8nCard v-if="isNudge">
			<N8nButton
				variant="ghost"
				size="small"
				icon="message-circle"
				:label="survey.teaser ?? i18n.baseText('microSurvey.nudge.default')"
				data-test-id="micro-survey-nudge"
				@click="store.open"
			/>
			<template #append>
				<N8nIconButton
					icon="x"
					variant="ghost"
					size="mini"
					:aria-label="i18n.baseText('microSurvey.close')"
					data-test-id="micro-survey-close"
					@click="store.dismiss"
				/>
			</template>
		</N8nCard>

		<N8nCard v-else>
			<div :class="$style.body">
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
					<N8nText tag="p" size="medium" bold :class="$style.heading">
						{{ survey.question }}
					</N8nText>
					<N8nSegmentControl
						:options="scoreOptions"
						size="large"
						:class="$style.scores"
						data-test-id="micro-survey-scores"
						@update:model-value="onScore"
					/>
					<div v-if="survey.lowLabel || survey.highLabel" :class="$style.labels">
						<N8nText size="small" color="text-light">{{ survey.lowLabel }}</N8nText>
						<N8nText size="small" color="text-light">{{ survey.highLabel }}</N8nText>
					</div>
				</template>

				<template v-else-if="store.stage === 'follow_up' && survey.followUp">
					<N8nText tag="p" size="medium" bold :class="$style.heading">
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
					:class="$style.heading"
					data-test-id="micro-survey-opted-out"
				>
					{{ i18n.baseText('microSurvey.optedOut') }}
				</N8nText>

				<N8nText v-else tag="p" size="medium" bold :class="$style.heading">
					{{ i18n.baseText('microSurvey.thanks') }}
				</N8nText>

				<div :class="$style.footer">
					<N8nText
						v-if="bookingUrl"
						size="xsmall"
						color="text-light"
						data-test-id="micro-survey-booking-notice"
					>
						{{ i18n.baseText('microSurvey.booking.notice') }}
					</N8nText>
					<N8nLink
						v-if="canOptOut"
						to="#"
						role="button"
						theme="text"
						size="xsmall"
						data-test-id="micro-survey-opt-out"
						@click.prevent="store.optOut"
					>
						{{ i18n.baseText('microSurvey.optOut') }}
					</N8nLink>
					<N8nLink
						:to="PRIVACY_POLICY_URL"
						new-window
						theme="text"
						size="xsmall"
						data-test-id="micro-survey-privacy-policy"
					>
						{{ i18n.baseText('microSurvey.privacyPolicy') }}
					</N8nLink>
				</div>
			</div>
		</N8nCard>
	</section>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion';

// Positions the card. N8nCard draws the surface itself.
.surface {
	// Bottom right, above the logs bar, so it never covers the canvas Execute button.
	position: fixed;
	bottom: var(--spacing--2xl);
	right: var(--spacing--md);
	z-index: var(--micro-survey--z);
	// No size token covers a floating card. 360px fits the score row and the footer line.
	width: min(360px, calc(100vw - 2 * var(--spacing--md)));
	border-radius: var(--radius);
	box-shadow: var(--shadow--sm);

	@include motion.popover-in;
}

// The closed prompt: one compact line that opens the question on click.
.nudge {
	--card--padding: var(--spacing--4xs) var(--spacing--4xs) var(--spacing--4xs) var(--spacing--2xs);

	width: auto;
	max-width: min(360px, calc(100vw - 2 * var(--spacing--md)));
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding-right: var(--spacing--lg);
}

.close {
	position: absolute;
	top: var(--spacing--2xs);
	right: var(--spacing--2xs);
}

.heading {
	margin: 0;
}

.scores {
	width: 100%;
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
}
</style>
