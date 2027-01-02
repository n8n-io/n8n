import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

const surveyStage = z
	.enum(['scale', 'text', 'choice', 'call', 'link'])
	.describe(
		"'scale' = a score question; 'text' = an open question; 'choice' = a question with options to pick; 'call' = the call offer; 'link' = a message with a link, such as an invite",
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
			'A micro survey became visible to the user, with its first question open. Fires once per survey per user, after the trigger action.',
		properties: z.object(surveyIdentity),
	},
	USER_RESPONDED_MICRO_SURVEY: {
		name: 'User responded micro survey',
		description: 'The user selected a score on a scale step of a micro survey.',
		properties: z.object({
			...surveyIdentity,
			step: surveyStep,
			score: z.number().describe('Selected score, from start to scale'),
			start: z.number().describe('Lowest possible score of the step: 0 or 1'),
			scale: z.number().describe('Highest possible score of the step'),
		}),
	},
	USER_ANSWERED_MICRO_SURVEY_CHOICE: {
		name: 'User answered micro survey choice',
		description:
			'The user picked one or more options on a choice step of a micro survey. The option labels come from the survey, not from the user.',
		properties: z.object({
			...surveyIdentity,
			step: surveyStep,
			choices: z
				.array(z.string())
				.describe(
					'Labels of the picked options, in the order the survey lists them. Without "Other"',
				),
			other: z.boolean().describe('True when the user picked the "Other" option'),
			multiple: z.boolean().describe('True when the step lets the user pick several options'),
			score: lastScore.optional(),
		}),
	},
	USER_SENT_MICRO_SURVEY_FEEDBACK: {
		name: 'User sent micro survey feedback',
		description: 'The user answered an open question of a micro survey.',
		properties: z.object({
			...surveyIdentity,
			step: surveyStep,
			feedback: z.string().describe('Free text the user wrote, at most 500 characters'),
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
			step: surveyStep,
		}),
	},
	USER_COMPLETED_MICRO_SURVEY: {
		name: 'User completed micro survey',
		description:
			'The user reached the thank-you screen of a micro survey: they answered or skipped every step that applied to them. Not sent when they closed it, ignored it or opted out. Fires once per survey per user. Completion rate is this event divided by "User shown micro survey".',
		properties: z.object({
			...surveyIdentity,
			steps_seen: z
				.number()
				.describe(
					'Number of steps the user saw. Steps that depend on an earlier answer can be left out, so it can be less than the number of steps in the survey',
				),
		}),
	},
	USER_DISMISSED_MICRO_SURVEY: {
		name: 'User dismissed micro survey',
		description:
			'A micro survey closed before the user finished it: the user closed it, or ignored it for 60 seconds.',
		properties: z.object({
			...surveyIdentity,
			stage: surveyStage,
			step: surveyStep,
			reason: z
				.enum(['closed', 'timed_out'])
				.describe(
					"'closed' = the user closed it; 'timed_out' = the user did not touch it for 60 seconds",
				),
		}),
	},
});
