import { z } from 'zod';

import { StrictTimeZoneSchema } from '../../schemas/timezone.schema';
import { Z } from '../../zod-class';
import { createTakeValidator, paginationSchema } from '../pagination/pagination.dto';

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

/**
 * A time zone name, such as `Europe/Berlin`. Postgres reads an offset such as `+05` with the
 * opposite sign to Luxon, so an offset falls back to UTC, like an unknown time zone.
 */
const UsageTimeZoneSchema = StrictTimeZoneSchema.refine((zone) => !/^[+-]/.test(zone))
	.optional()
	.catch(undefined);

const rangeShape = {
	startDate: z.coerce.date(),
	endDate: z.coerce.date(),
	/** Counts only the usage in this project. */
	projectId: z.string().min(1).max(36).optional(),
};

export class AssistantUsageQueryDto extends Z.class({
	...rangeShape,
	/** Time zone of the daily buckets. Defaults to UTC. */
	timeZone: UsageTimeZoneSchema,
}) {}

export class AssistantUsageUsersQueryDto extends Z.class({
	...rangeShape,
	...paginationSchema,
	take: createTakeValidator(100),
	sortBy: z
		.enum(ASSISTANT_USAGE_USERS_SORT_OPTIONS, {
			message: `sortBy must be one of: ${ASSISTANT_USAGE_USERS_SORT_OPTIONS.join(', ')}`,
		})
		.optional(),
}) {}

/** The table of projects shows all projects, so the query has no project. */
export class AssistantUsageProjectsQueryDto extends Z.class({
	startDate: rangeShape.startDate,
	endDate: rangeShape.endDate,
	...paginationSchema,
	take: createTakeValidator(100),
	sortBy: z
		.enum(ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS, {
			message: `sortBy must be one of: ${ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS.join(', ')}`,
		})
		.optional(),
}) {}
