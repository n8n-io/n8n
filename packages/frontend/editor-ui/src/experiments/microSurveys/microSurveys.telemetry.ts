import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { MicroSurveyTrigger } from './microSurveys.config';

/** Survey screens where the user can still act (close or opt out). */
export type MicroSurveyInteractiveStage = 'nudge' | 'question' | 'follow_up' | 'booking';

export function trackMicroSurveyShown(surveyId: string, trigger: MicroSurveyTrigger) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_SHOWN_MICRO_SURVEY, {
		survey_id: surveyId,
		trigger,
	});
}

export function trackMicroSurveyOpened(surveyId: string, trigger: MicroSurveyTrigger) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_OPENED_MICRO_SURVEY, {
		survey_id: surveyId,
		trigger,
	});
}

export function trackMicroSurveyFeedbackSent(
	surveyId: string,
	trigger: MicroSurveyTrigger,
	score: number,
	feedback: string,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_SENT_MICRO_SURVEY_FEEDBACK, {
		survey_id: surveyId,
		trigger,
		score,
		feedback,
	});
}

export function trackMicroSurveyResponded(
	surveyId: string,
	trigger: MicroSurveyTrigger,
	score: number,
	scale: number,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_RESPONDED_MICRO_SURVEY, {
		survey_id: surveyId,
		trigger,
		score,
		scale,
	});
}

export function trackMicroSurveyLinkClicked(
	surveyId: string,
	trigger: MicroSurveyTrigger,
	score: number,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_CLICKED_MICRO_SURVEY_LINK, {
		survey_id: surveyId,
		trigger,
		score,
	});
}

export function trackMicroSurveyOptedOut(
	surveyId: string,
	trigger: MicroSurveyTrigger,
	stage: MicroSurveyInteractiveStage,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_OPTED_OUT_OF_MICRO_SURVEYS, {
		survey_id: surveyId,
		trigger,
		stage,
	});
}

export function trackMicroSurveyDismissed(
	surveyId: string,
	trigger: MicroSurveyTrigger,
	stage: MicroSurveyInteractiveStage,
	reason: 'closed' | 'timed_out',
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_DISMISSED_MICRO_SURVEY, {
		survey_id: surveyId,
		trigger,
		stage,
		reason,
	});
}
