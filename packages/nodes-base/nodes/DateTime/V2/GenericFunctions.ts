import { DateTime } from 'luxon';
import moment from 'moment-timezone';
import type { IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

function extractUtcOffsetZone(date: string): string | undefined {
	const match =
		/(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*|\bGMT\s*|\bUTC\s*)([+-])(\d{2})(?::?(\d{2}))?\s*$/i.exec(
			date.trim(),
		);
	if (!match) return undefined;

	const [, sign, hours, minutes] = match;
	const parsedHours = Number(hours);
	const parsedMinutes = minutes ? Number(minutes) : 0;
	if (parsedHours > 23 || parsedMinutes > 59) return undefined;
	if (parsedHours === 0 && parsedMinutes === 0) return 'Etc/UTC';

	return minutes ? `UTC${sign}${hours}:${minutes}` : `UTC${sign}${hours}`;
}

export function parseDate(
	this: IExecuteFunctions,
	date: string | number | DateTime,
	options: Partial<{
		timezone: string;
		fromFormat: string;
	}> = {},
) {
	let parsedDate;

	if (date instanceof DateTime) {
		parsedDate = date;
	} else {
		// Check if the input is a number, don't convert to number if fromFormat is set
		if (!Number.isNaN(Number(date)) && !options.fromFormat) {
			//input is a number, convert to number in case it is a string formatted number
			date = Number(date);
			// check if the number is a timestamp in float format and convert to integer
			if (!Number.isInteger(date)) {
				date = date * 1000;
			}
		}

		let timezone = options.timezone;
		let preserveParsedZone = false;
		if (Number.isInteger(date)) {
			const timestampLengthInMilliseconds1990 = 12;
			// check if the number is a timestamp in seconds or milliseconds and create a moment object accordingly
			if (date.toString().length < timestampLengthInMilliseconds1990) {
				parsedDate = DateTime.fromSeconds(date as number);
			} else {
				parsedDate = DateTime.fromMillis(date as number);
			}
		} else {
			if (options.fromFormat) {
				preserveParsedZone = !timezone;
				parsedDate = DateTime.fromFormat(date as string, options.fromFormat, {
					zone: timezone || 'Etc/UTC',
					setZone: !timezone,
				});
			} else {
				if (!timezone) {
					timezone = extractUtcOffsetZone(date as string);
				}
				parsedDate = DateTime.fromISO(moment(date).toISOString());
			}
		}

		if (!preserveParsedZone) {
			parsedDate = parsedDate.setZone(timezone || 'Etc/UTC');
		}

		if (parsedDate.invalidReason === 'unparsable') {
			throw new NodeOperationError(this.getNode(), 'Invalid date format');
		}
	}
	return parsedDate;
}
