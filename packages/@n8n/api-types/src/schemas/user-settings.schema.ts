import { z } from 'zod';

export const npsSurveyRespondedSchema = z.object({
	lastShownAt: z.number(),
	responded: z.literal(true),
});

export const npsSurveyWaitingSchema = z.object({
	lastShownAt: z.number(),
	waitingForResponse: z.literal(true),
	ignoredCount: z.number(),
});

export const npsSurveySchema = z.union([npsSurveyRespondedSchema, npsSurveyWaitingSchema]);

const timestampSchema = z.number().int().nonnegative();

export const microSurveysStateSchema = z.object({
	shown: z
		.record(z.string().min(1).max(100), timestampSchema)
		.refine((shown) => Object.keys(shown).length <= 200, 'Too many surveys')
		.optional(),
	lastShownAt: timestampSchema.optional(),
	lastShownBy: z
		.record(z.string().min(1).max(50), timestampSchema)
		.refine((senders) => Object.keys(senders).length <= 20, 'Too many senders')
		.optional(),
	optedOutAt: timestampSchema.optional(),
	optedOutBy: z
		.record(z.string().min(1).max(50), timestampSchema)
		.refine((senders) => Object.keys(senders).length <= 20, 'Too many senders')
		.optional(),
});

export const userSettingsSchema = z.object({
	isOnboarded: z.boolean().optional(),
	firstSuccessfulWorkflowId: z.string().optional(),
	userActivated: z.boolean().optional(),
	userActivatedAt: z.number().optional(),
	allowSSOManualLogin: z.boolean().optional(),
	npsSurvey: npsSurveySchema.optional(),
	easyAIWorkflowOnboarded: z.boolean().optional(),
	userClaimedAiCredits: z.boolean().optional(),
	dismissedCallouts: z.record(z.string(), z.boolean()).optional(),
	locale: z.string().optional(),
	microSurveys: microSurveysStateSchema.optional(),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;
