import type { ServiceContext } from '../../core/service';
import type { StoredRecord } from '../../core/store';
import { CapacityExceededError } from '../../core/tenant';

/** The Google account of each tenant, as in the reference Gym. */
export const EMAIL = 'person@acme.test';
export const SCOPE =
	'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events';

/** Limits of the reference Gym: longer text is cut, as it cuts text into its buffers. */
export const MAX_TEXT = 256;
export const MAX_LOCATION = 128;
export const MAX_PAGE = 2500;
export const DEFAULT_PAGE = 250;
/** A limit of this Gym, not of the reference Gym: the attendees of one event. */
export const MAX_ATTENDEES = 100;

export const KIND = { calendar: 'gcal.calendar', event: 'gcal.event' } as const;

export interface Calendar extends StoredRecord {
	id: string;
	summary: string;
	timeZone: string;
	owner: string;
	primary: boolean;
}

/** The start or the end of an event: a `date` for an all-day event, else a `dateTime`. */
export interface EventTime {
	date?: string;
	dateTime?: string;
	timeZone?: string;
}

export interface CalendarEvent extends StoredRecord {
	calendarId: string;
	id: string;
	status: string;
	start: EventTime;
	end: EventTime;
	creator: string;
	organizer: string;
	iCalUID: string;
	/** Seconds since the epoch. */
	created: number;
	updated: number;
	sequence: number;
	summary?: string;
	description?: string;
	location?: string;
	colorId?: string;
	transparency?: string;
	visibility?: string;
	hangoutLink?: string;
	attendees?: unknown[];
}

export function put(context: ServiceContext, kind: string, key: string, record: StoredRecord) {
	if (!context.store.put(kind, key, record)) throw new CapacityExceededError();
}

export function eventKey(calendarId: string, eventId: string): string {
	return `${calendarId.toLowerCase()}/${eventId}`;
}

/** The keys of the events of each calendar, in the order of creation. */
export function eventIndex(context: ServiceContext): Map<string, string[]> {
	return context.store.index('gcal.events', () => new Map<string, string[]>());
}

/** A path segment, decoded, or `undefined` when it does not decode. */
export function decoded(raw: string): string | undefined {
	try {
		return decodeURIComponent(raw);
	} catch {
		return undefined;
	}
}

/** `true` for a query flag that is `true` or `1`. */
export const flag = (query: URLSearchParams, name: string) =>
	/^(true|1)$/i.test(query.get(name) ?? '');

/** The events of a calendar, the newest first, as the reference Gym lists them. */
export function eventsOf(context: ServiceContext, calendar: Calendar): CalendarEvent[] {
	const keys = eventIndex(context).get(calendar.id.toLowerCase()) ?? [];
	const out: CalendarEvent[] = [];
	for (let at = keys.length - 1; at >= 0; at--) {
		const event = context.store.get(KIND.event, keys[at]);
		if (event) out.push(event as CalendarEvent);
	}
	return out;
}

export function nowSeconds(context: ServiceContext): number {
	return Math.floor(context.now() / 1000);
}

/** A string, number or boolean of a JSON body as text, as the reference Gym reads a field. */
export function text(value: unknown, max = MAX_TEXT): string | undefined {
	if (typeof value === 'string') return value.slice(0, max);
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return undefined;
}

const DAY = 86_400;

/** The days since the epoch of a `YYYY-MM-DD` date, or `undefined` for a day that is not in the calendar. */
export function parseDate(raw: string): number | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
	if (!match) return undefined;
	const [year, month, day] = match.slice(1).map(Number);
	const date = new Date(0);
	// `setUTCFullYear` reads years 0 to 99 as they are, unlike `Date.UTC`.
	date.setUTCFullYear(year, month - 1, day);
	if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
	return Math.round(date.getTime() / (DAY * 1000));
}

const TIMESTAMP =
	/^(\d{4}-\d{2}-\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d*)?(Z|z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The seconds since the epoch of an RFC 3339 time or a date. A date, or a time without an offset,
 * is a local time in the zone of `offset`: UTC when omitted.
 */
export function parseTimestamp(raw: string, offset: OffsetAt = UTC): number | undefined {
	const match = TIMESTAMP.exec(raw.trim());
	if (!match) return undefined;
	const days = parseDate(match[1]);
	if (days === undefined) return undefined;
	if (match[2] === undefined) return fromLocal(days * DAY, offset);
	const [hour, minute, second] = [match[2], match[3], match[4] ?? '0'].map(Number);
	if (hour > 23 || minute > 59 || second > 59) return undefined;
	const local = days * DAY + hour * 3600 + minute * 60 + second;
	const zone = match[5];
	if (!zone) return fromLocal(local, offset);
	let shift = 0;
	if (zone.length === 6) {
		const [zoneHour, zoneMinute] = [zone.slice(1, 3), zone.slice(4)].map(Number);
		if (zoneHour > 23 || zoneMinute > 59) return undefined;
		shift = (zoneHour * 3600 + zoneMinute * 60) * (zone.startsWith('-') ? -1 : 1);
	}
	return local - shift;
}

/** The offset of a time zone from UTC at a moment, both in seconds. */
export type OffsetAt = (seconds: number) => number;

const UTC: OffsetAt = () => 0;

/** The offsets of a time zone, or `undefined` when the name is not a time zone. */
export function offsetIn(zone: string): OffsetAt | undefined {
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
	} catch {
		return undefined;
	}
	return (seconds) => {
		const parts = format.formatToParts(seconds * 1000);
		// `GMT-05:00`. For no offset, `GMT+00:00` or `GMT`.
		const name = parts.find((part) => part.type === 'timeZoneName')?.value ?? '';
		const [, sign, hours, minutes] = /^GMT([+-])(\d{2}):(\d{2})/.exec(name) ?? [];
		if (!sign) return 0;
		return (Number(hours) * 3600 + Number(minutes) * 60) * (sign === '-' ? -1 : 1);
	};
}

/**
 * The moment of a local time, given as if it were UTC. When the clock shows the time twice, it is
 * the first one. When the clock skips the time, it is the time after the skip, so a day without a
 * midnight starts at its first moment.
 */
function fromLocal(local: number, offset: OffsetAt): number {
	const moments = [local - DAY, local + DAY].map((near) => local - offset(near));
	const shown = moments.filter((moment) => moment + offset(moment) === local);
	return shown.length > 0 ? Math.min(...shown) : Math.max(...moments);
}

/** `YYYY-MM-DDTHH:MM:SS` with the offset, for example `-05:00`, or `Z` for no offset. */
export function formatTime(seconds: number, offset: OffsetAt = UTC): string {
	const shift = offset(seconds);
	const iso = new Date((seconds + shift) * 1000).toISOString();
	// RFC 3339 has years of four digits, so a time that the offset moves out of them stays in UTC.
	if (shift !== 0 && !/^\d{4}-/.test(iso)) return formatTime(seconds);
	const local = iso.slice(0, 19);
	if (shift === 0) return `${local}Z`;
	const minutes = Math.abs(shift) / 60;
	const two = (value: number) => String(value).padStart(2, '0');
	return `${local}${shift < 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** The moment of an event time. A `date` starts at midnight in the zone of `offset`. */
export function timeSeconds(time: EventTime, offset?: OffsetAt): number | undefined {
	const raw = time.date ?? time.dateTime;
	return raw === undefined ? undefined : parseTimestamp(raw, offset);
}
