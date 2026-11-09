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
const DEFAULT_COOLDOWN_DAYS = 14;

const followUpSchema = z.object({
	message: z.string().min(1),
	linkLabel: z.string().min(1),
	/** Booking page URL. The card shows it in an iframe on its booking screen. */
	url: z.string().url(),
	/** Title of the booking screen. */
	bookingTitle: z.string().min(1).optional(),
	/** Scores that see the follow-up. Empty or missing means every score. */
	scores: z.array(z.number().int()).optional(),
});

const surveySchema = z.object({
	id: z.string().min(1),
	trigger: z.string().min(1),
	/** Event properties that must match for an event trigger. All must be equal. */
	triggerProperties: z.record(z.string(), triggerPropertyValueSchema).optional(),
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

export const CALENDLY_ORIGIN = 'https://calendly.com';

function isCalendlyUrl(url: URL): boolean {
	return url.hostname === 'calendly.com' || url.hostname.endsWith('.calendly.com');
}

/**
 * Returns the URL to load in the booking iframe. Calendly needs the embed
 * parameters to show its inline layout and to post booking events to n8n.
 */
export function toBookingEmbedUrl(url: string, embedDomain: string): string {
	const parsed = new URL(url);
	if (isCalendlyUrl(parsed)) {
		parsed.searchParams.set('embed_type', 'Inline');
		parsed.searchParams.set('embed_domain', embedDomain);
		parsed.searchParams.set('hide_gdpr_banner', '1');
	}
	return parsed.toString();
}

/** True when a window message from the booking iframe reports a finished Calendly booking. */
export function isCalendlyBookingMessage(event: Pick<MessageEvent, 'origin' | 'data'>): boolean {
	if (event.origin !== CALENDLY_ORIGIN) return false;
	const data: unknown = event.data;
	return (
		typeof data === 'object' &&
		data !== null &&
		'event' in data &&
		data.event === 'calendly.event_scheduled'
	);
}
