import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT, redactTelemetryText } from '@n8n/telemetry';
import {
	MICRO_SURVEY_FEEDBACK_MAX_LENGTH,
	type MicroSurveyStepType,
	type MicroSurveyTrigger,
} from '@/experiments/microSurveys/microSurveys.config';

/** The step the user was on when they closed the survey or opted out. */
export type MicroSurveyTelemetryStage = MicroSurveyStepType;

type SurveyContext = { surveyId: string; trigger: MicroSurveyTrigger; sender: string };

function identity({ surveyId, trigger, sender }: SurveyContext) {
	return { survey_id: surveyId, trigger, sender };
}

export function trackMicroSurveyShown(context: SurveyContext) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_SHOWN_MICRO_SURVEY, identity(context));
}

export function trackMicroSurveyResponded(
	context: SurveyContext,
	step: number,
	score: number,
	range: { start: number; scale: number },
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_RESPONDED_MICRO_SURVEY, {
		...identity(context),
		step,
		score,
		start: range.start,
		scale: range.scale,
	});
}

export function trackMicroSurveyChoiceAnswered(
	context: SurveyContext,
	step: number,
	answer: { choices: string[]; other: boolean; multiple: boolean },
	score: number | undefined,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_ANSWERED_MICRO_SURVEY_CHOICE, {
		...identity(context),
		step,
		choices: answer.choices,
		other: answer.other,
		multiple: answer.multiple,
		...(score !== undefined && { score }),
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
		// Free text leaves the browser for analytics, so remove secrets and personal data
		// first, like every other free-text value n8n sends.
		feedback: redactTelemetryText(feedback, {
			maxLength: MICRO_SURVEY_FEEDBACK_MAX_LENGTH,
			redactDates: true,
		}),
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
	step: number,
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_OPTED_OUT_OF_MICRO_SURVEYS, {
		...identity(context),
		stage,
		step,
	});
}

export function trackMicroSurveyCompleted(context: SurveyContext, stepsSeen: number) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_COMPLETED_MICRO_SURVEY, {
		...identity(context),
		steps_seen: stepsSeen,
	});
}

export function trackMicroSurveyDismissed(
	context: SurveyContext,
	stage: MicroSurveyTelemetryStage,
	step: number,
	reason: 'closed' | 'timed_out',
) {
	useTelemetry().track(TELEMETRY_EVENT.MICRO_SURVEYS.USER_DISMISSED_MICRO_SURVEY, {
		...identity(context),
		stage,
		step,
		reason,
	});
}
