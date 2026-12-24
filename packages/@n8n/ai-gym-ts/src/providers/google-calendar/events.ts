import { createHash } from 'node:crypto';

import { isRecord, type ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceReply } from '../../core/service';
import {
	type Calendar,
	type CalendarEvent,
	DEFAULT_PAGE,
	decoded,
	type EventTime,
	eventIndex,
	eventKey,
	eventsOf,
	flag,
	formatTime,
	KIND,
	MAX_ATTENDEES,
	MAX_LOCATION,
	MAX_PAGE,
	nowSeconds,
	type OffsetAt,
	offsetIn,
	parseDate,
	parseTimestamp,
	put,
	text,
	timeSeconds,
} from './model';
import {
	apiError,
	badRequest,
	methodNotAllowed,
	noContent,
	notFound,
	notServed,
	reply,
} from './replies';

const MEET_LINK = 'https://meet.google.com/abc-defg-hij';

/** The values of `status` that Google accepts. */
const STATUSES = ['confirmed', 'tentative', 'cancelled'];

/**
 * An event ID of the client: 5 to 1024 lowercase letters and digits. Google accepts only the
 * letters `a` to `v` (base32hex). The reference Gym and the conformance cases also use `w` to
 * `z`, so this Gym accepts them too.
 */
const EVENT_ID = /^[a-z0-9]{5,1024}$/;

/** The parameters that Google refuses together with `syncToken`. */
const NOT_WITH_SYNC_TOKEN = ['timeMin', 'timeMax', 'updatedMin', 'q', 'iCalUID', 'orderBy'];

/** `/calendars/{calendar}/events` and the routes under it. `tail` is the path after `/events`. */
export function events(
	context: ServiceContext,
	request: ParsedRequest,
	calendar: Calendar,
	tail: string,
	caller: string,
): ServiceReply {
	const { method } = request;
	if (tail === '') {
		if (method === 'GET') return listEvents(context, request, calendar);
		if (method === 'POST') return insertEvent(context, request, calendar, caller);
		return methodNotAllowed();
	}
	const [rawId, ...rest] = tail.slice(1).split('/');
	// quickAdd, import, watch, move and instances come in part 2.
	if (rest.length > 0 || ['quickAdd', 'import', 'watch'].includes(rawId)) {
		return notServed(request.path);
	}
	const id = decoded(rawId);
	if (id === undefined) return badRequest('invalid eventId', 'invalid');
	if (method === 'GET') {
		const event = findEvent(context, calendar, id);
		if (!event) return notFound('event');
		const offset = responseOffset(request.query, calendar);
		return offset ? reply(200, eventJson(event, calendar, offset)) : badRequest('invalid timeZone');
	}
	if (method === 'PATCH' || method === 'PUT') return patchEvent(context, request, calendar, id);
	if (method === 'DELETE') return deleteEvent(context, calendar, id);
	return methodNotAllowed();
}

/**
 * How `get` and `list` write the event times: in the zone of the `timeZone` parameter, or else of
 * the calendar. The `timeZone` of an event is its own zone, so it can differ from the offset.
 * https://developers.google.com/workspace/calendar/api/concepts/events-calendars#calendar_time_zone
 */
const responseOffset = (query: URLSearchParams, calendar: Calendar) =>
	offsetIn(query.get('timeZone') || calendar.timeZone);

function findEvent(context: ServiceContext, calendar: Calendar, id: string) {
	return context.store.get(KIND.event, eventKey(calendar.id, id)) as CalendarEvent | undefined;
}

/** `true` when the body asks for a repeating event, which part 2 of the port serves. */
function repeats(body: Record<string, unknown>): boolean {
	const { recurrence } = body;
	return (
		Array.isArray(recurrence) &&
		recurrence.some((line) => typeof line === 'string' && /^RRULE:/i.test(line))
	);
}

function insertEvent(
	context: ServiceContext,
	request: ParsedRequest,
	calendar: Calendar,
	caller: string,
): ServiceReply {
	if (request.rawBody === '' || request.invalidJson) return badRequest('invalid JSON');
	const body = request.fields ?? {};
	const clientId = text(body.id, Number.POSITIVE_INFINITY);
	if (clientId !== undefined && !EVENT_ID.test(clientId)) {
		return badRequest('Invalid resource id value.', 'invalid');
	}
	const now = nowSeconds(context);
	const event: CalendarEvent = {
		calendarId: calendar.id,
		id: clientId ?? newEventId(context, calendar),
		status: 'confirmed',
		start: {},
		end: {},
		creator: caller,
		organizer: caller,
		iCalUID: '',
		created: now,
		updated: now,
		sequence: 0,
	};
	const failure = applyTimes(body, calendar, event, false) ?? applyFields(body, event);
	if (failure) return badRequest(failure);
	if (repeats(body)) return notServed(`${request.path} with recurrence`);
	if (findEvent(context, calendar, event.id)) {
		return apiError(409, 'duplicate', 'The requested identifier already exists.');
	}
	event.iCalUID = `${event.id}@google.com`;
	const key = eventKey(calendar.id, event.id);
	put(context, KIND.event, key, event);
	const index = eventIndex(context);
	const keys = index.get(calendar.id.toLowerCase());
	if (keys) keys.push(key);
	else index.set(calendar.id.toLowerCase(), [key]);
	context.recordChange('event.created', { type: 'event', id: event.id });
	return reply(200, eventJson(event, calendar), 'event.created');
}

/** `ev` and 24 hex digits, from the tenant and a sequence, as the reference Gym makes them. */
function newEventId(context: ServiceContext, calendar: Calendar): string {
	for (;;) {
		const digest = createHash('sha256')
			.update(`${context.tenantId}\u0000${context.nextSeq()}\u0000cal-event`)
			.digest('hex');
		const id = `ev${digest.slice(0, 24)}`;
		if (!findEvent(context, calendar, id)) return id;
	}
}

/**
 * PATCH and PUT: the reference Gym merges both, and raises the sequence. A deleted event
 * answers 410, as Google does. A change to `status: cancelled` is a delete.
 */
function patchEvent(
	context: ServiceContext,
	request: ParsedRequest,
	calendar: Calendar,
	id: string,
): ServiceReply {
	if (request.invalidJson) return badRequest('invalid JSON');
	const stored = findEvent(context, calendar, id);
	if (!stored) return notFound('event');
	if (stored.status === 'cancelled') return deleted();
	const event: CalendarEvent = { ...stored, start: { ...stored.start }, end: { ...stored.end } };
	if (request.rawBody !== '') {
		const body = request.fields ?? {};
		const failure = applyTimes(body, calendar, event, true) ?? applyFields(body, event);
		if (failure) return badRequest(failure);
		if (repeats(body)) return notServed(`${request.path} with recurrence`);
	}
	const change = event.status === 'cancelled' ? 'event.deleted' : 'event.updated';
	saveChange(context, calendar, event, change);
	return reply(200, eventJson(event, calendar), change);
}

/** A deleted event stays, as `cancelled`: a list with `showDeleted=true` shows it. */
function deleteEvent(context: ServiceContext, calendar: Calendar, id: string): ServiceReply {
	const stored = findEvent(context, calendar, id);
	if (!stored) return notFound('event');
	if (stored.status === 'cancelled') return deleted();
	saveChange(context, calendar, { ...stored, status: 'cancelled' }, 'event.deleted');
	return noContent('event.deleted');
}

const deleted = () => apiError(410, 'deleted', 'Resource has been deleted');

function saveChange(
	context: ServiceContext,
	calendar: Calendar,
	event: CalendarEvent,
	change: string,
) {
	event.updated = Math.max(event.updated + 1, nowSeconds(context));
	event.sequence += 1;
	put(context, KIND.event, eventKey(calendar.id, event.id), event);
	context.recordChange(change, { type: 'event', id: event.id });
}

/** Reads `start` and `end`. Returns the message of a 400, or `undefined`. */
function applyTimes(
	body: Record<string, unknown>,
	calendar: Calendar,
	event: CalendarEvent,
	patch: boolean,
): string | undefined {
	if (!patch && (!('start' in body) || !('end' in body))) return 'start and end are required';
	for (const side of ['start', 'end'] as const) {
		if (!(side in body)) continue;
		const time = readTime(body[side], calendar.timeZone);
		if (typeof time === 'string') return time;
		event[side] = time;
	}
	// The same moments as in a list: a `date` starts at midnight in the zone of the calendar.
	const offset = offsetIn(calendar.timeZone);
	const start = timeSeconds(event.start, offset);
	if (start === undefined) return 'invalid start time';
	const end = timeSeconds(event.end, offset);
	if (end === undefined) return 'invalid end time';
	return end <= start ? 'timeRangeEmpty: end must be after start' : undefined;
}

/**
 * A `date` wins over a `dateTime`. A `dateTime` is saved in UTC, with its time zone name. Without
 * an offset, it is a local time in that zone.
 */
function readTime(value: unknown, calendarZone: string): EventTime | string {
	const spec = isRecord(value) ? value : {};
	const date = text(spec.date);
	if (date) return parseDate(date) === undefined ? 'invalid date' : { date };
	const dateTime = text(spec.dateTime);
	if (dateTime) {
		const timeZone = text(spec.timeZone) || calendarZone;
		const seconds = parseTimestamp(dateTime, offsetIn(timeZone) ?? offsetIn(calendarZone));
		if (seconds === undefined) return 'invalid dateTime';
		return { dateTime: formatTime(seconds), timeZone };
	}
	return 'start/end needs date or dateTime';
}

/** Reads the other fields. Returns the message of a 400, or `undefined`. */
function applyFields(body: Record<string, unknown>, event: CalendarEvent): string | undefined {
	for (const field of [
		'summary',
		'description',
		'colorId',
		'transparency',
		'visibility',
	] as const) {
		const value = text(body[field]);
		if (value !== undefined) event[field] = value;
	}
	const location = text(body.location, MAX_LOCATION);
	if (location !== undefined) event.location = location;
	const status = text(body.status);
	if (status) {
		if (!STATUSES.includes(status)) return 'invalid status';
		event.status = status;
	}
	if (Array.isArray(body.attendees)) {
		if (body.attendees.length > MAX_ATTENDEES) return 'too many attendees';
		const valid = (attendee: unknown) =>
			isRecord(attendee) && typeof attendee.email === 'string' && attendee.email !== '';
		if (!body.attendees.every(valid)) return 'each attendee needs an email';
		event.attendees = body.attendees;
	}
	if (isRecord(body.conferenceData) && 'createRequest' in body.conferenceData) {
		event.hangoutLink = MEET_LINK;
	}
	return undefined;
}

export function eventJson(
	event: CalendarEvent,
	calendar: Calendar,
	offset = offsetIn(calendar.timeZone),
): Record<string, unknown> {
	const time = (value: EventTime): EventTime => {
		const seconds = value.dateTime === undefined ? undefined : timeSeconds(value);
		return seconds === undefined ? value : { ...value, dateTime: formatTime(seconds, offset) };
	};
	const person = (email: string) => ({
		email,
		self: email.toLowerCase() === calendar.owner.toLowerCase(),
	});
	// The fields that the event has, in the order of the reference Gym.
	const optional = (...names: Array<keyof CalendarEvent>) =>
		Object.fromEntries(names.filter((name) => event[name]).map((name) => [name, event[name]]));
	return {
		kind: 'calendar#event',
		etag: String(event.updated),
		id: event.id,
		status: event.status,
		htmlLink: `https://www.google.com/calendar/event?eid=${event.id}`,
		created: formatTime(event.created),
		updated: formatTime(event.updated),
		...optional('summary', 'description', 'location'),
		creator: person(event.creator),
		organizer: person(event.organizer),
		start: time(event.start),
		end: time(event.end),
		...optional('colorId', 'transparency', 'visibility', 'hangoutLink'),
		sequence: event.sequence,
		iCalUID: event.iCalUID,
		...optional('attendees'),
	};
}

type ListOptions = Exclude<ReturnType<typeof listOptions>, string>;

function listOptions(query: URLSearchParams) {
	const singleEvents = flag(query, 'singleEvents');
	const bound = (name: 'timeMin' | 'timeMax' | 'updatedMin') => {
		const raw = query.get(name);
		return raw ? (parseTimestamp(raw) ?? `invalid ${name}`) : undefined;
	};
	const timeMin = bound('timeMin');
	if (typeof timeMin === 'string') return timeMin;
	const timeMax = bound('timeMax');
	if (typeof timeMax === 'string') return timeMax;
	const updatedMin = bound('updatedMin');
	if (typeof updatedMin === 'string') return updatedMin;
	const offset = decodePageToken(query.get('pageToken'));
	if (offset === undefined) return 'invalid pageToken';
	// A sync token holds the time of the last page that gave it: the changes since then.
	const syncedAt = query.has('syncToken') ? decodePageToken(query.get('syncToken')) : undefined;
	if (syncedAt === undefined && query.has('syncToken')) return 'invalid syncToken';
	const mixed = query.has('syncToken') && NOT_WITH_SYNC_TOKEN.find((name) => query.has(name));
	if (mixed) return `syncToken cannot be used with ${mixed}`;
	if (timeMin !== undefined && timeMax !== undefined && timeMax <= timeMin) {
		return 'timeMax must be later than timeMin';
	}
	const orderBy = query.get('orderBy') ?? '';
	if (orderBy === 'startTime' && !singleEvents) {
		return 'orderBy=startTime requires singleEvents=true';
	}
	if (orderBy !== '' && orderBy !== 'startTime' && orderBy !== 'updated') return 'invalid orderBy';
	const size = Number.parseInt(query.get('maxResults') ?? '', 10);
	const since = syncedAt ?? updatedMin;
	return {
		timeMin,
		timeMax,
		updatedMin: since,
		query: (query.get('q') ?? '').trim().toLowerCase(),
		iCalUID: query.get('iCalUID') ?? undefined,
		orderBy,
		// As Google: with `updatedMin` or a sync token, a list shows the deleted events too.
		showDeleted: flag(query, 'showDeleted') || since !== undefined,
		pageSize: size > 0 ? Math.min(size, MAX_PAGE) : DEFAULT_PAGE,
		offset,
	};
}

/** The text of an attendee that `q` searches: the email and the name, not the JSON keys. */
const attendeeText = (attendee: unknown) =>
	isRecord(attendee) ? [attendee.email, attendee.displayName].map((value) => text(value)) : [];

/** `offset` is the one of the calendar: an all-day event is on the days of the calendar zone. */
function matches(event: CalendarEvent, options: ListOptions, offset?: OffsetAt): boolean {
	if (event.status === 'cancelled' && !options.showDeleted) return false;
	const start = timeSeconds(event.start, offset);
	const end = timeSeconds(event.end, offset);
	if (start === undefined || end === undefined) return false;
	if (options.timeMin !== undefined && end <= options.timeMin) return false;
	if (options.timeMax !== undefined && start >= options.timeMax) return false;
	if (options.updatedMin !== undefined && event.updated < options.updatedMin) return false;
	if (options.iCalUID !== undefined && event.iCalUID !== options.iCalUID) return false;
	if (!options.query) return true;
	const haystack = [event.summary, event.description, event.location];
	haystack.push(...(event.attendees ?? []).flatMap(attendeeText));
	return haystack.some((field) => field?.toLowerCase().includes(options.query));
}

/** `events.list`: the events of one calendar that match, one page at a time. */
function listEvents(
	context: ServiceContext,
	request: ParsedRequest,
	calendar: Calendar,
): ServiceReply {
	const options = listOptions(request.query);
	if (typeof options === 'string') return badRequest(options);
	const offset = responseOffset(request.query, calendar);
	if (!offset) return badRequest('invalid timeZone');
	const calendarOffset = offsetIn(calendar.timeZone);
	const found = eventsOf(context, calendar).filter((event) =>
		matches(event, options, calendarOffset),
	);
	if (options.orderBy === 'startTime') {
		const startOf = (event: CalendarEvent) => timeSeconds(event.start, calendarOffset) ?? 0;
		found.sort((a, b) => startOf(a) - startOf(b));
	} else if (options.orderBy === 'updated') {
		found.sort((a, b) => a.updated - b.updated);
	}
	const page = found.slice(options.offset, options.offset + options.pageSize);
	const next = options.offset + page.length;
	return reply(200, {
		kind: 'calendar#events',
		etag: '"sim"',
		summary: calendar.summary,
		timeZone: calendar.timeZone,
		updated: formatTime(nowSeconds(context)),
		items: page.map((event) => eventJson(event, calendar, offset)),
		// The sync token is the time of the last page, in the format of a page token. It does
		// not hold the query, as a Google token does. A change to an earlier page while the
		// client reads the next pages is older than the token, so a list with it misses it.
		...(next < found.length
			? { nextPageToken: encodePageToken(next) }
			: { nextSyncToken: encodePageToken(nowSeconds(context)) }),
	});
}

/** A page token holds the offset of the next page: `c:<offset>` in base64url, as in the reference Gym. */
function encodePageToken(offset: number): string {
	return Buffer.from(`c:${offset}`).toString('base64url');
}

/** The offset of a page token: 0 without a token, `undefined` for a token that it did not make. */
function decodePageToken(token: string | null): number | undefined {
	if (!token) return 0;
	if (token.length > 24) return undefined;
	const match = /^c:(\d+)$/.exec(Buffer.from(token, 'base64url').toString('utf8'));
	return match ? Number(match[1]) : undefined;
}
