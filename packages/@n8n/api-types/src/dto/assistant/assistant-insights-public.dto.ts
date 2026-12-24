import '../../openapi-extend';

import { z } from 'zod';

import {
	ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS,
	ASSISTANT_USAGE_USERS_SORT_OPTIONS,
} from './assistant-usage-query.dto';
import { StrictTimeZoneSchema } from '../../schemas/timezone.schema';
import { Z } from '../../zod-class';
import { InsightsSummaryQueryPublicDto } from '../insights/insights-summary-public.dto';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';

const { startDate, endDate } = InsightsSummaryQueryPublicDto.schema.shape;
const range = {
	startDate: startDate.openapi({
		description: 'Inclusive start. Defaults to seven days before the end.',
	}),
	endDate: endDate.openapi({ description: 'Inclusive end. Defaults to now.' }),
};
const projectRange = {
	...range,
	projectId: z.string().min(1).max(36).optional().openapi({ description: 'Filter by project ID.' }),
};
const page = { cursor: z.string().optional(), limit: publicApiPaginationSchema.limit };

export class AssistantSummaryQueryPublicDto extends Z.class(projectRange, { strict: true }) {}
export class AssistantTimeQueryPublicDto extends Z.class(
	{
		...projectRange,
		timeZone: StrictTimeZoneSchema.refine((zone) => !/^[+-]/.test(zone))
			.optional()
			.openapi({ description: 'IANA time zone for daily totals. Defaults to UTC.' }),
	},
	{ strict: true },
) {}
export class AssistantUserQueryPublicDto extends Z.class(
	{ ...projectRange, ...page, sortBy: z.enum(ASSISTANT_USAGE_USERS_SORT_OPTIONS).optional() },
	{ strict: true },
) {}
export class AssistantProjectQueryPublicDto extends Z.class(
	{ ...range, ...page, sortBy: z.enum(ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS).optional() },
	{ strict: true },
) {}

const count = z.object({ value: z.number(), unit: z.literal('count') });
const tokens = z.object({ value: z.number(), unit: z.literal('token') });
const metrics = {
	conversations: count.openapi({ description: 'Distinct threads in which users sent messages.' }),
	messages: count.openapi({ description: 'Messages sent by users.' }),
	workflowsCreated: count,
	agentsCreated: count,
	dataTablesCreated: count,
	inputTokens: tokens.openapi({ description: 'Total input, including cache reads and writes.' }),
	uncachedInputTokens: tokens.openapi({ description: 'Input excluding cache reads and writes.' }),
	cacheReadTokens: tokens,
	cacheWriteTokens: tokens,
	outputTokens: tokens,
};
const summary = {
	...metrics,
	activeUsers: count.openapi({
		description: 'Distinct users who sent a message. Deleted users count as one user.',
	}),
};

export class AssistantSummaryPublicDto extends Z.class(summary) {}
export class AssistantTimePublicDto extends Z.class({
	data: z.array(z.object({ date: z.iso.date(), ...summary })),
}) {}
export class AssistantUserPagePublicDto extends Z.class({
	data: z.array(
		z.object({
			userId: z.string().nullable(),
			lastUsedAt: z.iso.datetime().nullable(),
			...metrics,
		}),
	),
	nextCursor: z.string().nullable(),
}) {}
export class AssistantProjectPagePublicDto extends Z.class({
	data: z.array(z.object({ projectId: z.string().nullable(), ...summary })),
	nextCursor: z.string().nullable(),
}) {}
export class AssistantCreditsPublicDto extends Z.class({
	creditsQuota: z.number(),
	creditsClaimed: z.number(),
}) {}
