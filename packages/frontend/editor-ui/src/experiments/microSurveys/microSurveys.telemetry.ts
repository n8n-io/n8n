import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { MicroSurveyStepType, MicroSurveyTrigger } from './microSurveys.config';

/** Where the user was when they closed the survey or opted out. */
export type MicroSurveyTelemetryStage = 'nudge' | MicroSurveyStepType;

type SurveyContext = { surveyId: string; trigger: MicroSurveyTrigger; sender: string };

function identity({ surveyId, trigger, sender }: SurveyContext) {
	return { survey_id: surveyId, trigger, sender };
}

export function trackMicroSurveyShown(context: SurveyContext) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_SHOWN_MICRO_SURVEY, identity(context));
}

export function trackMicroSurveyOpened(context: SurveyContext) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_OPENED_MICRO_SURVEY, identity(context));
}

export function trackMicroSurveyResponded(
	context: SurveyContext,
	step: number,
	score: number,
	scale: number,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_RESPONDED_MICRO_SURVEY, {
		...identity(context),
		step,
		score,
		scale,
	});
}

export function trackMicroSurveyFeedbackSent(
	context: SurveyContext,
	step: number,
	feedback: string,
	score: number | undefined,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_SENT_MICRO_SURVEY_FEEDBACK, {
		...identity(context),
		step,
		feedback,
		...(score !== undefined && { score }),
	});
}

export function trackMicroSurveyLinkClicked(
	context: SurveyContext,
	step: number,
	score: number | undefined,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_CLICKED_MICRO_SURVEY_LINK, {
		...identity(context),
		step,
		...(score !== undefined && { score }),
	});
}

export function trackMicroSurveyOptedOut(
	context: SurveyContext,
	stage: MicroSurveyTelemetryStage,
	step: number | undefined,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_OPTED_OUT_OF_MICRO_SURVEYS, {
		...identity(context),
		stage,
		...(step !== undefined && { step }),
	});
}

export function trackMicroSurveyDismissed(
	context: SurveyContext,
	stage: MicroSurveyTelemetryStage,
	step: number | undefined,
	reason: 'closed' | 'timed_out',
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_DISMISSED_MICRO_SURVEY, {
		...identity(context),
		stage,
		...(step !== undefined && { step }),
		reason,
	});
}
