import type { LicenseState } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { DateTime } from 'luxon';

/** The longest date range that the usage endpoints accept: a year, leap day included. */
const MAX_RANGE_DAYS = 366;

export function assertAssistantUsageRange(
	{ startDate, endDate }: { startDate: Date; endDate: Date },
	licenseState: LicenseState,
): void {
	if (startDate > endDate) {
		throw new BadRequestError('The start date must be before the end date');
	}
	if (endDate.getTime() - startDate.getTime() > MAX_RANGE_DAYS * Time.days.toMilliseconds) {
		throw new BadRequestError(`The date range must not be longer than ${MAX_RANGE_DAYS} days`);
	}

	// `-1` means no limit.
	const maxHistoryDays = licenseState.getInsightsMaxHistory();
	if (maxHistoryDays === -1) return;
	// Whole days back from the start of today, as the Insights dashboard counts them.
	const oldestDay = DateTime.now().startOf('day').minus({ days: maxHistoryDays });
	if (DateTime.fromJSDate(startDate).startOf('day') < oldestDay) {
		throw new ForbiddenError(
			`Your license shows the usage of the last ${maxHistoryDays} days only`,
		);
	}
}
