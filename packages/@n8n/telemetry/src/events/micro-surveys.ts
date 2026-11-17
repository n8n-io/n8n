import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

const surveyStage = z
	.enum(['nudge', 'question', 'follow_up', 'booking'])
	.describe(
		"'nudge' = the small closed prompt; 'question' = the score screen; 'follow_up' = the written feedback screen; 'booking' = the call offer after the feedback",
	);

const surveyIdentity = {
	survey_id: z
		.string()
		.describe('ID of the survey in the micro_surveys PostHog flag payload. Maps to the question'),
	trigger: z
		.string()
		.describe(
			"The user action that caused the survey to show: 'workflow_published', 'agent_published', or the name of the telemetry event set as the survey trigger",
		),
};

export const MICRO_SURVEYS_TELEMETRY = defineTelemetryEvents({
	USER_SHOWN_MICRO_SURVEY: {
		name: 'User shown micro survey',
		description:
			'A micro survey card became visible to the user. Fires once per survey per user, after the trigger action.',
		properties: z.object(surveyIdentity),
	},
	USER_OPENED_MICRO_SURVEY: {
		name: 'User opened micro survey',
		description: 'The user clicked the small micro survey prompt and opened the question.',
		properties: z.object(surveyIdentity),
	},
	USER_RESPONDED_MICRO_SURVEY: {
		name: 'User responded micro survey',
		description: 'The user selected a score on a micro survey.',
		properties: z.object({
			...surveyIdentity,
			score: z.number().describe('Selected score, from 1 to scale'),
			scale: z.number().describe('Highest possible score of the survey'),
		}),
	},
	USER_CLICKED_MICRO_SURVEY_LINK: {
		name: 'User clicked micro survey link',
		description:
			'The user clicked the book-a-call button on the call offer that follows the written feedback. The booking page opens in a new tab.',
		properties: z.object({
			...surveyIdentity,
			score: z.number(),
		}),
	},
	USER_SENT_MICRO_SURVEY_FEEDBACK: {
		name: 'User sent micro survey feedback',
		description: 'The user wrote and sent feedback after a micro survey answer.',
		properties: z.object({
			...surveyIdentity,
			score: z.number(),
			feedback: z.string().describe('Free text the user wrote, at most 1000 characters'),
		}),
	},
	USER_OPTED_OUT_OF_MICRO_SURVEYS: {
		name: 'User opted out of micro surveys',
		description:
			'The user asked not to see micro surveys again. No micro survey shows to this user after this event.',
		properties: z.object({
			...surveyIdentity,
			stage: surveyStage,
		}),
	},
	USER_DISMISSED_MICRO_SURVEY: {
		name: 'User dismissed micro survey',
		description:
			'A micro survey closed before the user finished it: the user closed it, or the small prompt timed out.',
		properties: z.object({
			...surveyIdentity,
			stage: surveyStage,
			reason: z
				.enum(['closed', 'timed_out'])
				.describe("'closed' = the user closed it; 'timed_out' = the small prompt was ignored"),
		}),
	},
});
