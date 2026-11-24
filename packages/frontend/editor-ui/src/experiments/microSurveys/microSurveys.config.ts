import { z } from 'zod';
import { isRecord } from '@n8n/utils/is-record';

/**
 * PostHog flag that carries the micro survey definitions in its payload.
 * Researchers edit the payload in PostHog. A change needs no release.
 */
export const MICRO_SURVEYS_FLAG = 'micro_surveys';

/**
 * Triggers with a dedicated hook in the code. Any other trigger is the name of
 * a telemetry event, as it shows in PostHog (for example "User opened nodes panel").
 */
export const BUILT_IN_MICRO_SURVEY_TRIGGERS = [
	'workflow_published',
	'agent_published',
	'n8n_opened',
] as const;

/** Fires once per page load, when a signed-in user opens n8n. For announcements. */
export const N8N_OPENED_TRIGGER = 'n8n_opened';

/** The team that sends a survey. "Don't show again" stops only that sender. */
export const DEFAULT_MICRO_SURVEY_SENDER = 'research';
export type MicroSurveyTrigger = string;

const triggerPropertyValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type MicroSurveyTriggerProperties = Record<string, string | number | boolean>;

const DEFAULT_SCALE = 5;
const DEFAULT_DELAY_MS = 1500;
const DEFAULT_COOLDOWN_DAYS = 30;
const MAX_STEPS = 10;

/** Longest answer an open question accepts. */
export const MICRO_SURVEY_FEEDBACK_MAX_LENGTH = 500;

/** Linked from every survey card. */
export const PRIVACY_POLICY_URL = 'https://n8n.io/legal/privacy';

/** Shows a step only when an earlier scale step got one of these scores. */
const showIfSchema = z.object({
	/** Number of an earlier scale step, counting from 1. */
	step: z.number().int().min(1),
	scores: z.array(z.number().int()).min(1),
});

const scaleStepSchema = z.object({
	type: z.literal('scale'),
	question: z.string().min(1),
	scale: z.number().int().min(2).max(10).default(DEFAULT_SCALE),
	lowLabel: z.string().optional(),
	highLabel: z.string().optional(),
	showIf: showIfSchema.optional(),
});

const textStepSchema = z.object({
	type: z.literal('text'),
	question: z.string().min(1),
	placeholder: z.string().min(1).optional(),
	/** When false (the default), the user can skip the question. */
	required: z.boolean().default(false),
	showIf: showIfSchema.optional(),
});

const callStepSchema = z.object({
	type: z.literal('call'),
	/** Heading, for example "Got 20 minutes to talk to us?". */
	question: z.string().min(1).optional(),
	/** One sentence about the call. Without it, the card shows only the heading and the button. */
	body: z.string().min(1).optional(),
	buttonLabel: z.string().min(1).optional(),
	/**
	 * Booking page URL, for example the research Calendly. It opens in a new tab,
	 * so no third party loads inside n8n before the user chooses to book.
	 */
	url: z.string().url(),
	showIf: showIfSchema.optional(),
});

/** A message with a link, for example an event invite or a feature announcement. */
const linkStepSchema = z.object({
	type: z.literal('link'),
	question: z.string().min(1),
	body: z.string().min(1).optional(),
	buttonLabel: z.string().min(1).optional(),
	/** Opens in a new tab. */
	url: z.string().url(),
	showIf: showIfSchema.optional(),
});

const stepSchema = z.discriminatedUnion('type', [
	scaleStepSchema,
	textStepSchema,
	callStepSchema,
	linkStepSchema,
]);

const dateSchema = z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid date');

export type MicroSurveyStep = z.infer<typeof stepSchema>;
export type MicroSurveyStepType = MicroSurveyStep['type'];

const surveySchema = z
	.object({
		id: z.string().min(1),
		trigger: z.string().min(1),
		sender: z.string().min(1).max(50).default(DEFAULT_MICRO_SURVEY_SENDER),
		/**
		 * Name of another PostHog flag. The survey shows only to users who have it on,
		 * so PostHog release conditions (country, plan, cohort) pick the audience.
		 */
		audienceFlag: z.string().min(1).optional(),
		/** The survey shows only from this date. */
		startsAt: dateSchema.optional(),
		/** The survey stops showing after this date. */
		endsAt: dateSchema.optional(),
		/** Enterprise customers are skipped unless the survey includes them. */
		includeEnterprise: z.boolean().default(false),
		/** Event properties that must match for an event trigger. All must be equal. */
		triggerProperties: z.record(z.string(), triggerPropertyValueSchema).optional(),
		/** Heading of the last screen. Defaults to "Thanks for your feedback!". */
		thanks: z.string().min(1).max(120).optional(),
		/**
		 * Skips new users: the account must be 30 days old and activated (one
		 * successful workflow). On unless a survey turns it off, for example for Growth.
		 */
		experiencedUsersOnly: z.boolean().default(true),
		delayMs: z.number().int().min(0).max(30_000).default(DEFAULT_DELAY_MS),
		/** Shown one at a time, in this order. Any mix of scales, open questions and calls. */
		steps: z.array(stepSchema).min(1).max(MAX_STEPS),
	})
	.superRefine((survey, ctx) => {
		survey.steps.forEach((step, index) => {
			if (!step.showIf) return;
			const target = survey.steps[step.showIf.step - 1];
			if (step.showIf.step > index || target?.type !== 'scale') {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['steps', index, 'showIf', 'step'],
					message: 'showIf must point to an earlier scale step',
				});
			}
		});
	});

export type MicroSurvey = z.infer<typeof surveySchema>;

export type MicroSurveysConfig = {
	surveys: MicroSurvey[];
	/** Minimum days between two micro surveys for one user, across all surveys. */
	cooldownDays: number;
	/**
	 * Local testing only: surveys show every time, and nothing is saved to the
	 * user's history. The store ignores it outside development builds.
	 */
	testMode: boolean;
};

/**
 * Converts the first payload format (one question plus a `followUp`) to steps,
 * so surveys saved in that format keep working.
 */
function toStepsFormat(entry: unknown): unknown {
	if (!isRecord(entry) || 'steps' in entry || typeof entry.question !== 'string') return entry;

	const { question, scale, lowLabel, highLabel, followUp, ...rest } = entry;
	const steps: unknown[] = [{ type: 'scale', question, scale, lowLabel, highLabel }];

	if (isRecord(followUp)) {
		const scores = Array.isArray(followUp.scores) ? followUp.scores : [];
		const showIf = scores.length > 0 ? { step: 1, scores } : undefined;
		steps.push({
			type: 'text',
			question: followUp.message,
			placeholder: followUp.feedbackPlaceholder,
			showIf,
		});
		if (followUp.url) {
			steps.push({
				type: 'call',
				question: followUp.bookingMessage,
				buttonLabel: followUp.linkLabel,
				url: followUp.url,
				showIf,
			});
		}
	}

	return { ...rest, steps };
}

/**
 * Parses the flag payload. Each survey is parsed on its own, so one bad entry
 * does not disable the others.
 */
export function parseMicroSurveysConfig(payload: unknown): MicroSurveysConfig {
	const config: MicroSurveysConfig = {
		surveys: [],
		cooldownDays: DEFAULT_COOLDOWN_DAYS,
		testMode: false,
	};
	if (!isRecord(payload)) return config;

	config.testMode = payload.testMode === true;

	if (typeof payload.cooldownDays === 'number' && payload.cooldownDays >= 0) {
		config.cooldownDays = payload.cooldownDays;
	}

	if (!Array.isArray(payload.surveys)) return config;

	for (const entry of payload.surveys) {
		const result = surveySchema.safeParse(toStepsFormat(entry));
		if (result.success) config.surveys.push(result.data);
	}

	return config;
}

/**
 * True when the step has no condition, or when its scale step got a listed score.
 * `scores` maps step numbers (from 1) to the score given on that step.
 */
export function isStepVisible(step: MicroSurveyStep, scores: Record<number, number>): boolean {
	if (!step.showIf) return true;
	const score = scores[step.showIf.step];
	return score !== undefined && step.showIf.scores.includes(score);
}

/** True when `now` is inside the survey's optional start and end dates. */
export function isWithinDates(survey: MicroSurvey, now = Date.now()): boolean {
	if (survey.startsAt && now < Date.parse(survey.startsAt)) return false;
	if (survey.endsAt && now > Date.parse(survey.endsAt)) return false;
	return true;
}

/** True when the event properties contain every property the survey asks for. */
export function matchesTriggerProperties(
	survey: MicroSurvey,
	properties: Record<string, unknown> = {},
): boolean {
	const expected = survey.triggerProperties;
	if (!expected) return true;
	return Object.entries(expected).every(([key, value]) => properties[key] === value);
}
