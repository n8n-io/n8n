import { z } from 'zod';

export const ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS = [
	'conversations:asc',
	'conversations:desc',
	'messages:asc',
	'messages:desc',
	'workflowsCreated:asc',
	'workflowsCreated:desc',
	'agentsCreated:asc',
	'agentsCreated:desc',
	'dataTablesCreated:asc',
	'dataTablesCreated:desc',
	'tokens:asc',
	'tokens:desc',
] as const;

export type AssistantUsageProjectsSortBy = (typeof ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS)[number];

export const ASSISTANT_USAGE_USERS_SORT_OPTIONS = [
	...ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS,
	'lastUsedAt:asc',
	'lastUsedAt:desc',
] as const;

export type AssistantUsageUsersSortBy = (typeof ASSISTANT_USAGE_USERS_SORT_OPTIONS)[number];

/** Resources that the Assistant created. A resource counts once, however often it was built. */
const createdCountsShape = {
	workflowsCreated: z.number(),
	agentsCreated: z.number(),
	dataTablesCreated: z.number(),
};

/** Messages that users sent, and the conversations that they sent them in. */
const messageCountsShape = {
	conversations: z.number(),
	messages: z.number(),
};

/** Tokens that the model calls of the Assistant used, background and helper calls included. */
const tokenCountsShape = {
	/** Input tokens, cache reads and writes included. */
	inputTokens: z.number(),
	outputTokens: z.number(),
};

export const assistantUsageSummarySchema = z.object({
	...messageCountsShape,
	/** Users who sent at least one message. */
	activeUsers: z.number(),
	...createdCountsShape,
});
export type AssistantUsageSummary = z.infer<typeof assistantUsageSummarySchema>;

export const assistantUsageDaySchema = z.object({
	/** ISO date in the requested time zone, such as `2026-11-18`. */
	date: z.string(),
	...messageCountsShape,
	...createdCountsShape,
	...tokenCountsShape,
});
export type AssistantUsageDay = z.infer<typeof assistantUsageDaySchema>;

/** Usage of the n8n Assistant on this instance, for admins. */
export const assistantUsageResponseSchema = z.object({
	summary: assistantUsageSummarySchema,
	/** Every day of the range, with zeros for days without usage. */
	byDay: z.array(assistantUsageDaySchema),
});
export type AssistantUsageResponse = z.infer<typeof assistantUsageResponseSchema>;

export const assistantUsageUserSchema = z.object({
	/** `null` groups the usage of deleted users. */
	userId: z.string().nullable(),
	firstName: z.string().nullable(),
	lastName: z.string().nullable(),
	email: z.string().nullable(),
	...messageCountsShape,
	...createdCountsShape,
	...tokenCountsShape,
	/** When the user last sent a message in the range. */
	lastUsedAt: z.string().nullable(),
});
export type AssistantUsageUser = z.infer<typeof assistantUsageUserSchema>;

/** One page of the users who used the Assistant in the range. */
export const assistantUsageUsersResponseSchema = z.object({
	count: z.number(),
	data: z.array(assistantUsageUserSchema),
});
export type AssistantUsageUsersResponse = z.infer<typeof assistantUsageUsersResponseSchema>;

export const assistantUsageProjectSchema = z.object({
	/** `null` groups the usage without a project, and the usage of deleted projects. */
	projectId: z.string().nullable(),
	/** A personal project has the name `First Last <email>`. */
	name: z.string().nullable(),
	type: z.enum(['personal', 'team']).nullable(),
	...messageCountsShape,
	...createdCountsShape,
	...tokenCountsShape,
});
export type AssistantUsageProject = z.infer<typeof assistantUsageProjectSchema>;

/** One page of the projects with usage in the range. */
export const assistantUsageProjectsResponseSchema = z.object({
	count: z.number(),
	data: z.array(assistantUsageProjectSchema),
});
export type AssistantUsageProjectsResponse = z.infer<typeof assistantUsageProjectsResponseSchema>;
