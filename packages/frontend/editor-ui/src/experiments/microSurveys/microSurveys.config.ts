import { z } from 'zod';

/**
 * PostHog flag that carries the micro survey definitions in its payload.
 * Researchers edit the payload in PostHog. A change needs no release.
 */
export const MICRO_SURVEYS_FLAG = 'micro_surveys';

/**
 * Triggers with a dedicated hook in the code. Any other trigger is the name of
 * a telemetry event, as it shows in PostHog (for example "User opened nodes panel").
 */
export const BUILT_IN_MICRO_SURVEY_TRIGGERS = ['workflow_published', 'agent_published'] as const;
export type MicroSurveyTrigger = string;

const triggerPropertyValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type MicroSurveyTriggerProperties = Record<string, string | number | boolean>;

const DEFAULT_SCALE = 5;
const DEFAULT_DELAY_MS = 1500;
const DEFAULT_COOLDOWN_DAYS = 30;

/** Longest feedback text the follow-up screen accepts. */
export const MICRO_SURVEY_FEEDBACK_MAX_LENGTH = 1000;

/** Linked from every survey card. */
export const PRIVACY_POLICY_URL = 'https://n8n.io/legal/privacy';

const followUpSchema = z.object({
	/** Heading of the written feedback screen, for example "Want to tell us more?". */
	message: z.string().min(1),
	/** Placeholder of the feedback box, for example "What made it hard?". */
	feedbackPlaceholder: z.string().min(1).optional(),
	/** Heading of the call offer that follows the feedback, for example "Thanks for sharing. Want to talk it through?". */
	bookingMessage: z.string().min(1).optional(),
	/** Label of the book-a-call button. */
	linkLabel: z.string().min(1).optional(),
	/**
	 * Booking page URL, for example the research Calendly. It opens in a new tab,
	 * so no third party loads inside n8n before the user chooses to book.
	 * Without it, the survey ends after the written feedback.
	 */
	url: z.string().url().optional(),
	/** Scores that see the follow-up. Empty or missing means every score. */
	scores: z.array(z.number().int()).optional(),
});

const surveySchema = z.object({
	id: z.string().min(1),
	trigger: z.string().min(1),
	/** Event properties that must match for an event trigger. All must be equal. */
	triggerProperties: z.record(z.string(), triggerPropertyValueSchema).optional(),
	/** Text of the small closed prompt, for example "Quick question about publishing?". */
	teaser: z.string().min(1).optional(),
	question: z.string().min(1),
	lowLabel: z.string().optional(),
	highLabel: z.string().optional(),
	scale: z.number().int().min(2).max(10).default(DEFAULT_SCALE),
	delayMs: z.number().int().min(0).max(30_000).default(DEFAULT_DELAY_MS),
	followUp: followUpSchema.optional(),
});

export type MicroSurvey = z.infer<typeof surveySchema>;

export type MicroSurveysConfig = {
	surveys: MicroSurvey[];
	/** Minimum days between two micro surveys for one user, across all surveys. */
	cooldownDays: number;
};

/**
 * Parses the flag payload. Each survey is parsed on its own, so one bad entry
 * does not disable the others.
 */
export function parseMicroSurveysConfig(payload: unknown): MicroSurveysConfig {
	const config: MicroSurveysConfig = { surveys: [], cooldownDays: DEFAULT_COOLDOWN_DAYS };
	if (typeof payload !== 'object' || payload === null) return config;

	const record: Record<string, unknown> = { ...payload };
	if (typeof record.cooldownDays === 'number' && record.cooldownDays >= 0) {
		config.cooldownDays = record.cooldownDays;
	}

	if (!Array.isArray(record.surveys)) return config;

	for (const entry of record.surveys) {
		const result = surveySchema.safeParse(entry);
		if (result.success) config.surveys.push(result.data);
	}

	return config;
}

export function shouldShowFollowUp(survey: MicroSurvey, score: number): boolean {
	if (!survey.followUp) return false;
	const scores = survey.followUp.scores;
	return !scores || scores.length === 0 || scores.includes(score);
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
