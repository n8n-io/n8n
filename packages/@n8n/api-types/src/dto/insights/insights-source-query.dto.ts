import { z } from 'zod';

import { insightsSourceReportPartSchema } from '../../schemas/insights-source.schema';
import { StrictTimeZoneSchema } from '../../schemas/timezone.schema';
import { Z } from '../../zod-class';
import { createTakeValidator, paginationSchema } from '../pagination/pagination.dto';

const rangeShape = {
	/** Without it, the range starts 7 days before its end. */
	startDate: z.coerce.date().optional(),
	/** Without it, the range ends now. */
	endDate: z.coerce.date().optional(),
	/** Counts only the data of this project. */
	projectId: z.string().min(1).max(36).optional(),
	/**
	 * A time zone name, such as `Europe/Berlin`. Postgres reads an offset such as `+05` with the
	 * opposite sign to Luxon, so an offset falls back to UTC, like an unknown time zone.
	 */
	timeZone: StrictTimeZoneSchema.refine((zone) => !/^[+-]/.test(zone))
		.optional()
		.catch(undefined),
};

export class InsightsSourceQueryDto extends Z.class({
	...rangeShape,
	/** Returns only this part of the report, so the source does not query the other one. */
	part: insightsSourceReportPartSchema.optional(),
	/** Returns only these metrics, separated by commas. Insights checks the values. */
	metrics: z
		.string()
		.transform((ids) => ids.split(','))
		.optional(),
}) {}

export class InsightsSourceBreakdownQueryDto extends Z.class({
	...rangeShape,
	...paginationSchema,
	take: createTakeValidator(100),
	/** Each breakdown has its own sort options, so Insights checks the value. */
	sortBy: z.string().optional(),
}) {}
