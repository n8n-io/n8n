import { z } from 'zod';
import { isRecord } from '@n8n/utils/is-record';

// No imports from the app: the survey builder runs this file on its own to check
// that n8n accepts every survey it makes. The flag name is MICRO_SURVEYS_EXPERIMENT.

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

/** The team that sends a survey. The opt-out stops only that sender. */
export const DEFAULT_MICRO_SURVEY_SENDER = 'research';
export type MicroSurveyTrigger = string;

const triggerPropertyValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type MicroSurveyTriggerProperties = Record<string, string | number | boolean>;

const DEFAULT_SCALE = 5;
const DEFAULT_DELAY_MS = 1500;
const DEFAULT_COOLDOWN_DAYS = 30;
const MAX_STEPS = 10;

/**
 * The user settings on the server reject longer ids and sender names. One bad
 * value would make every later history save fail, so the payload must not have one.
 */
export const MICRO_SURVEY_MAX_ID_LENGTH = 100;
export const MICRO_SURVEY_MAX_SENDER_LENGTH = 50;

/** Longest answer an open question accepts. */
export const MICRO_SURVEY_FEEDBACK_MAX_LENGTH = 500;

/** Linked from every survey card. */
export const PRIVACY_POLICY_URL = 'https://n8n.io/legal/privacy';

/** Longest option of a choice step: about what fits on one line of the card. */
export const MICRO_SURVEY_MAX_OPTION_LENGTH = 40;

/** Value of the "Other" option in answers and in `showIf.choices`. */
export const MICRO_SURVEY_OTHER_CHOICE = '$other';

/**
 * Shows a step only after a given answer to an earlier step: one of these
 * scores on a scale step, or one of these options on a choice step.
 */
const showIfSchema = z
	.object({
		/** Number of an earlier scale or choice step, counting from 1. */
		step: z.number().int().min(1),
		scores: z.array(z.number().int()).min(1).optional(),
		/** Option labels, or MICRO_SURVEY_OTHER_CHOICE for "Other". */
		choices: z.array(z.string().min(1)).min(1).optional(),
	})
	.strict();

const scaleStepSchema = z
	.object({
		type: z.literal('scale'),
		question: z.string().min(1),
		/** Lowest score: 0 (for example for 0 to 10) or 1 (the default). */
		start: z.union([z.literal(0), z.literal(1)]).default(1),
		/** Highest score, from 1 to 10. */
		scale: z.number().int().min(1).max(10).default(DEFAULT_SCALE),
		lowLabel: z.string().optional(),
		highLabel: z.string().optional(),
		showIf: showIfSchema.optional(),
	})
	.strict()
	.refine((step) => step.scale > step.start, {
		message: 'A scale needs at least two scores',
		path: ['scale'],
	});

const textStepSchema = z
	.object({
		type: z.literal('text'),
		question: z.string().min(1),
		placeholder: z.string().min(1).optional(),
		/** When false (the default), the user can skip the question. */
		required: z.boolean().default(false),
		showIf: showIfSchema.optional(),
	})
	.strict();

/** Options to pick from: one, or several when `multiple` is on. */
const choiceStepSchema = z
	.object({
		type: z.literal('choice'),
		question: z.string().min(1),
		// One line on the card: an option button does not wrap its label.
		options: z.array(z.string().trim().min(1).max(MICRO_SURVEY_MAX_OPTION_LENGTH)).min(2).max(6),
		/** When true, the user can pick several options and then moves on. */
		multiple: z.boolean().default(false),
		/** Adds an "Other" option, always last. A later text step can ask what. */
		other: z.boolean().default(false),
		/** Shows the options in a random order, so the first one is not picked more. */
		shuffle: z.boolean().default(false),
		/** When false (the default), the user can skip the question. */
		required: z.boolean().default(false),
		showIf: showIfSchema.optional(),
	})
	.strict()
	.refine(
		(step) =>
			new Set(step.options.map((option) => option.toLowerCase())).size === step.options.length,
		{ message: 'Each option must be different', path: ['options'] },
	)
	.refine((step) => !step.options.includes(MICRO_SURVEY_OTHER_CHOICE), {
		message: `"${MICRO_SURVEY_OTHER_CHOICE}" is reserved for the Other option`,
		path: ['options'],
	});

const callStepSchema = z
	.object({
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
	})
	.strict();

/** A message with a link, for example an event invite or a feature announcement. */
const linkStepSchema = z
	.object({
		type: z.literal('link'),
		question: z.string().min(1),
		body: z.string().min(1).optional(),
		buttonLabel: z.string().min(1).optional(),
		/** Opens in a new tab. */
		url: z.string().url(),
		showIf: showIfSchema.optional(),
	})
	.strict();

// A union, not a discriminated union: the refined step schemas are no plain objects.
const stepSchema = z.union([
	scaleStepSchema,
	textStepSchema,
	choiceStepSchema,
	callStepSchema,
	linkStepSchema,
]);

/** Global roles a survey can target. */
export const MICRO_SURVEY_ROLES = ['owner', 'admin', 'member'] as const;
export type MicroSurveyRole = (typeof MICRO_SURVEY_ROLES)[number];

const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

// A day ("2026-12-31") or a full time with a time zone ("2026-12-31T18:00:00Z").
// A time without a zone would mean a different moment in each browser.
// The offset must have a colon ("+01:00"): browsers do not all read "+0100" alike.
const dateSchema = z.union([
	z.string().date(),
	z
		.string()
		.datetime({ offset: true })
		.regex(/(Z|[+-]\d{2}:\d{2})$/),
]);

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A day as a start date begins at 00:00 UTC. As an end date it includes the whole
 * day, until 23:59:59 UTC, the same as the survey builder writes it.
 */
function toTime(value: string, edge: 'start' | 'end'): number {
	if (!DAY_ONLY.test(value)) return Date.parse(value);
	return Date.parse(edge === 'start' ? `${value}T00:00:00Z` : `${value}T23:59:59.999Z`);
}

/** Survey keys that older payloads can still have. They no longer do anything. */
const RETIRED_SURVEY_KEYS = ['teaser'];

function withoutRetiredKeys(entry: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(entry).filter(([key]) => !RETIRED_SURVEY_KEYS.includes(key)),
	);
}

export type MicroSurveyStep = z.infer<typeof stepSchema>;
export type MicroSurveyStepType = MicroSurveyStep['type'];

const surveySchema = z
	.object({
		id: z.string().min(1).max(MICRO_SURVEY_MAX_ID_LENGTH),
		trigger: z.string().min(1),
		sender: z
			.string()
			.min(1)
			.max(MICRO_SURVEY_MAX_SENDER_LENGTH)
			.default(DEFAULT_MICRO_SURVEY_SENDER),
		/**
		 * Name of another PostHog flag. The survey shows only to users who have it on,
		 * so PostHog release conditions (country, plan, cohort) pick the audience.
		 */
		audienceFlag: z.string().min(1).optional(),
		/** The survey shows only from this date. */
		startsAt: dateSchema.optional(),
		/** The survey stops showing after this date. */
		endsAt: dateSchema.optional(),
		/**
		 * A test send: the survey shows only on these n8n instances (the Instance ID
		 * in Help > About n8n). A test does not use or start the sender's cooldown, and
		 * it skips the Enterprise and experienced-user rules, so the tester always sees it.
		 */
		testInstances: z.array(z.string().min(1).max(100)).min(1).max(20).optional(),
		/** Only users with one of these global roles. Without it, every role. */
		roles: z.array(z.enum(MICRO_SURVEY_ROLES)).min(1).optional(),
		/** Only n8n Cloud, or only self-hosted instances. Without it, both. */
		hosting: z.enum(['cloud', 'self-hosted']).optional(),
		/** Only instances on one of these plans, for example "Starter". Case does not matter. */
		plans: z.array(z.string().min(1).max(50)).min(1).max(20).optional(),
		/** Only accounts at least this many days old. */
		minAccountAgeDays: z.number().int().min(0).max(3650).optional(),
		/** Only accounts at most this many days old, for example for new-user surveys. */
		maxAccountAgeDays: z.number().int().min(0).max(3650).optional(),
		/** Only activated users (true), or only users not activated yet (false). */
		activated: z.boolean().optional(),
		/** Only instances on this n8n version or later, for example "2.4.0". */
		minVersion: z.string().regex(VERSION_PATTERN).optional(),
		/**
		 * Only this share of the users who fit the other rules, from 1 to 100. Each user
		 * always gets the same answer for a survey, so nobody moves in and out.
		 */
		samplePercent: z.number().int().min(1).max(100).optional(),
		/**
		 * The survey builder takes the survey down after this many people saw it.
		 * n8n does not count. It only accepts the setting.
		 */
		maxShown: z.number().int().min(1).max(1_000_000).optional(),
		/** Enterprise, Embed and OEM customers are skipped unless the survey includes them. */
		includeEnterprise: z.boolean().default(false),
		/**
		 * Event properties that must match for an event trigger. All must be equal.
		 * Built-in triggers have no properties, so they cannot use this.
		 */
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
	// An older n8n must skip a survey with a setting it does not know. If it ignored
	// the setting instead, a filter added later would show the survey to everyone.
	.strict()
	.superRefine((survey, ctx) => {
		survey.steps.forEach((step, index) => {
			const issue = step.showIf && showIfIssue(step.showIf, survey.steps, index);
			if (issue) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['steps', index, 'showIf'],
					message: issue,
				});
			}
		});

		// "Experienced users only" means accounts 30+ days old and activated, so these
		// filters would leave nobody. The survey builder checks the same.
		if (survey.experiencedUsersOnly) {
			if (survey.maxAccountAgeDays !== undefined && survey.maxAccountAgeDays < 30) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['maxAccountAgeDays'],
					message: 'experiencedUsersOnly needs accounts 30 or more days old',
				});
			}
			if (survey.activated === false) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['activated'],
					message: 'experiencedUsersOnly needs activated users',
				});
			}
		}

		if (
			survey.minAccountAgeDays !== undefined &&
			survey.maxAccountAgeDays !== undefined &&
			survey.minAccountAgeDays > survey.maxAccountAgeDays
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['maxAccountAgeDays'],
				message: 'maxAccountAgeDays must not be less than minAccountAgeDays',
			});
		}

		if (survey.triggerProperties && isBuiltInTrigger(survey.trigger)) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['triggerProperties'],
				message: `"${survey.trigger}" has no properties to match`,
			});
		}

		if (
			survey.startsAt &&
			survey.endsAt &&
			toTime(survey.startsAt, 'start') > toTime(survey.endsAt, 'end')
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['endsAt'],
				message: 'endsAt must be after startsAt',
			});
		}
	});

export type MicroSurvey = z.infer<typeof surveySchema>;

type ShowIf = z.infer<typeof showIfSchema>;

/**
 * Why a condition cannot work, or null when it can. A condition points to an
 * earlier step and lists scores of a scale step, or options of a choice step.
 */
function showIfIssue(
	showIf: ShowIf,
	steps: Array<z.infer<typeof stepSchema>>,
	index: number,
): string | null {
	const target = showIf.step <= index ? steps[showIf.step - 1] : undefined;
	if (showIf.scores && showIf.choices) return 'showIf takes scores or choices, not both';

	if (showIf.scores) {
		if (target?.type !== 'scale') return 'showIf scores must point to an earlier scale step';
		if (showIf.scores.some((score) => score < target.start || score > target.scale)) {
			return `showIf scores must be between ${target.start} and ${target.scale}`;
		}
		return null;
	}

	if (showIf.choices) {
		if (target?.type !== 'choice') return 'showIf choices must point to an earlier choice step';
		const allowed = [...target.options, ...(target.other ? [MICRO_SURVEY_OTHER_CHOICE] : [])];
		if (showIf.choices.some((choice) => !allowed.includes(choice))) {
			return 'showIf choices must be options of that step';
		}
		return null;
	}

	return 'showIf needs scores or choices';
}

function isBuiltInTrigger(trigger: string): boolean {
	return BUILT_IN_MICRO_SURVEY_TRIGGERS.some((builtIn) => builtIn === trigger);
}

export type MicroSurveysConfig = {
	surveys: MicroSurvey[];
	/** Minimum days between two micro surveys from the same sender, for one user. */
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
function toStepsFormat(input: unknown): unknown {
	if (!isRecord(input)) return input;
	// The strict schema rejects unknown keys, so drop the retired ones first.
	const entry = withoutRetiredKeys(input);
	if ('steps' in entry || typeof entry.question !== 'string') return entry;

	const { question, scale, lowLabel, highLabel, followUp, ...rest } = entry;
	const steps: unknown[] = [{ type: 'scale', question, scale, lowLabel, highLabel }];

	if (isRecord(followUp)) {
		// The first format did not check the scores, so keep only those the scale has.
		const highest = typeof scale === 'number' ? scale : DEFAULT_SCALE;
		const scores = Array.isArray(followUp.scores)
			? followUp.scores.filter((score) => Number.isInteger(score) && score >= 1 && score <= highest)
			: [];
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
 * Answers so far, by step number (from 1): a score for a scale step, or the
 * picked options for a choice step.
 */
export type MicroSurveyAnswers = Record<number, number | string[]>;

/**
 * True when the step has no condition, or when the step it points to got one of
 * the listed scores or options.
 */
export function isStepVisible(step: MicroSurveyStep, answers: MicroSurveyAnswers): boolean {
	const showIf = step.showIf;
	if (!showIf) return true;
	const answer = answers[showIf.step];
	if (typeof answer === 'number') return showIf.scores?.includes(answer) ?? false;
	if (Array.isArray(answer)) return answer.some((choice) => showIf.choices?.includes(choice));
	return false;
}

/** True when `now` is inside the survey's optional start and end dates. */
/**
 * Sales-led plans: Enterprise and its variants, Embed partner licenses and OEM
 * licenses. Their names vary, for example "Enterprise Reseller" or
 * "<partner> Embed Partner License", so the check looks for words in the name.
 */
const SALES_LED_PLAN_PATTERN = /enterprise|embed|partner|\boem\b/i;

export function isSalesLedPlan(planName: string): boolean {
	return SALES_LED_PLAN_PATTERN.test(planName);
}

export function isWithinDates(survey: MicroSurvey, now = Date.now()): boolean {
	// A date that does not parse counts as outside the dates, so a survey never runs forever.
	if (survey.startsAt) {
		const startsAt = toTime(survey.startsAt, 'start');
		if (Number.isNaN(startsAt) || now < startsAt) return false;
	}
	if (survey.endsAt) {
		const endsAt = toTime(survey.endsAt, 'end');
		if (Number.isNaN(endsAt) || now > endsAt) return false;
	}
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

/**
 * True when `version` ("2.4.1") is the same as `minimum` ("2.4.0") or later. Only
 * the three numbers count, so "2.4.0-rc.1" counts as 2.4.0. Hand-written, not
 * `semver`: the survey builder runs this file without the editor's packages.
 */
export function isVersionAtLeast(version: string, minimum: string): boolean {
	const parse = (value: string) => value.split(/[.-]/).slice(0, 3).map(Number);
	const [current, required] = [parse(version), parse(minimum)];
	for (let index = 0; index < 3; index++) {
		const a = current[index] ?? 0;
		const b = required[index] ?? 0;
		if (Number.isNaN(a)) return false;
		if (a !== b) return a > b;
	}
	return true;
}

/**
 * A stable number from 0 to 99 for one user and one survey (FNV-1a hash). The same
 * user gets the same number for a survey in every browser, and a new number for
 * each survey, so a sample does not always pick the same people.
 */
export function sampleBucket(userKey: string, surveyId: string): number {
	let hash = 0x811c9dc5;
	for (const char of `${userKey}:${surveyId}`) {
		hash ^= char.charCodeAt(0);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash % 100;
}
