import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

const surveyStage = z
	.enum(['nudge', 'scale', 'text', 'call', 'link'])
	.describe(
		"'nudge' = the small closed prompt; 'scale' = a score question; 'text' = an open question; 'call' = the call offer; 'link' = a message with a link, such as an invite",
	);

const surveyStep = z
	.number()
	.describe('Position of the step in the survey, counting from 1. Surveys can have up to 10 steps');

const lastScore = z
	.number()
	.describe('Score given on the most recent scale step before this one, if the survey had one');

const surveyIdentity = {
	survey_id: z
		.string()
		.describe('ID of the survey in the micro_surveys PostHog flag payload. Maps to the questions'),
	trigger: z
		.string()
		.describe(
			"The user action that caused the survey to show: 'workflow_published', 'agent_published', 'n8n_opened', or the name of the telemetry event set as the survey trigger",
		),
	sender: z.string().describe("The team that sent the survey, for example 'research' or 'cs'"),
};

export const MICRO_SURVEYS_TELEMETRY = defineTelemetryEvents({
	USER_SHOWN_MICRO_SURVEY: {
		name: 'User shown micro survey',
		description:
			'A micro survey prompt became visible to the user. Fires once per survey per user, after the trigger action.',
		properties: z.object(surveyIdentity),
	},
	USER_OPENED_MICRO_SURVEY: {
		name: 'User opened micro survey',
		description: 'The user clicked the small micro survey prompt and opened the first step.',
		properties: z.object(surveyIdentity),
	},
	USER_RESPONDED_MICRO_SURVEY: {
		name: 'User responded micro survey',
		description: 'The user selected a score on a scale step of a micro survey.',
		properties: z.object({
			...surveyIdentity,
			step: surveyStep,
			score: z.number().describe('Selected score, from 1 to scale'),
			scale: z.number().describe('Highest possible score of the step'),
		}),
	},
	USER_SENT_MICRO_SURVEY_FEEDBACK: {
		name: 'User sent micro survey feedback',
		description: 'The user answered an open question of a micro survey.',
		properties: z.object({
			...surveyIdentity,
			step: surveyStep,
			feedback: z.string().describe('Free text the user wrote, at most 1000 characters'),
			score: lastScore.optional(),
		}),
	},
	USER_CLICKED_MICRO_SURVEY_LINK: {
		name: 'User clicked micro survey link',
		description:
			'The user clicked the button on a call or link step of a micro survey. The link opens in a new tab.',
		properties: z.object({
			...surveyIdentity,
			step: surveyStep,
			score: lastScore.optional(),
		}),
	},
	USER_OPTED_OUT_OF_MICRO_SURVEYS: {
		name: 'User opted out of micro surveys',
		description:
			'The user asked not to see micro surveys from this sender again. Surveys from other senders can still show.',
		properties: z.object({
			...surveyIdentity,
			stage: surveyStage,
			step: surveyStep.optional(),
		}),
	},
	USER_DISMISSED_MICRO_SURVEY: {
		name: 'User dismissed micro survey',
		description:
			'A micro survey closed before the user finished it: the user closed it, or the small prompt timed out.',
		properties: z.object({
			...surveyIdentity,
			stage: surveyStage,
			step: surveyStep.optional(),
			reason: z
				.enum(['closed', 'timed_out'])
				.describe("'closed' = the user closed it; 'timed_out' = the small prompt was ignored"),
		}),
	},
});
