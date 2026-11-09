import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

const surveyStage = z
	.enum(['question', 'follow_up', 'booking'])
	.describe(
		"'question' = the score screen; 'follow_up' = the call offer after an answer; 'booking' = the embedded booking calendar",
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
			'The user clicked the follow-up button that shows after a micro survey answer. The card then shows the embedded booking calendar.',
		properties: z.object({
			...surveyIdentity,
			score: z.number(),
		}),
	},
	USER_BOOKED_MICRO_SURVEY_SESSION: {
		name: 'User booked micro survey session',
		description:
			'The user finished a booking in the calendar embedded in a micro survey. Fires only for booking tools that report bookings to n8n (Calendly).',
		properties: z.object({
			...surveyIdentity,
			score: z.number(),
			provider: z.enum(['calendly']),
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
		description: 'The user closed a micro survey card.',
		properties: z.object({
			...surveyIdentity,
			stage: surveyStage,
		}),
	},
});
