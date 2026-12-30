import type { ConformanceCase } from '../../conformance/conformance';

const C = 'https://www.googleapis.com/calendar/v3';
const EVENTS = `${C}/calendars/primary/events`;
const json = { 'content-type': 'application/json' };

/** Paths that hold an ID that each Gym derives from its tenant, or a time of the write. */
const EVENT_IDS = /^body(\.items\[\d+\])?\.(id|htmlLink|iCalUID|etag)$/;
/** Paths that hold the time of a write or of a list: etags and the sync token. */
const TIMES = /^body((\.items\[\d+\])?\.etag|\.nextSyncToken)$/;

const memoText = (memo: Record<string, unknown>, key: string) =>
	typeof memo[key] === 'string' ? memo[key] : 'none';

function call(
	name: string,
	method: string,
	url: ConformanceCase['url'],
	body?: unknown,
	extra: Partial<ConformanceCase> = {},
): ConformanceCase {
	return {
		name,
		service: 'google-calendar',
		method,
		url,
		headers: json,
		body,
		...extra,
		mask: [TIMES, ...(extra.mask ?? [])],
	};
}

/** An event body as the node (v1.3) sends it for "create": UTC times, the time zone of the workflow. */
const meeting = (start: string, end: string, fields: Record<string, unknown> = {}) => ({
	start: { dateTime: start, timeZone: 'Europe/Berlin' },
	end: { dateTime: end, timeZone: 'Europe/Berlin' },
	recurrence: [],
	...fields,
});

/**
 * Google Calendar as the n8n Google Calendar node calls it: the calendar list of its calendar
 * picker, and the event operations create, get, get many, update and delete.
 */
export const GOOGLE_CALENDAR_CASES: ConformanceCase[] = [
	call('calendar list (node: calendar picker)', 'GET', `${C}/users/me/calendarList?maxResults=100`),
	call('calendar list entry (primary)', 'GET', `${C}/users/me/calendarList/primary`),
	call('calendar list entry (unknown)', 'GET', `${C}/users/me/calendarList/nope%40example.com`),
	call('calendar (primary)', 'GET', `${C}/calendars/primary`),
	call('calendar (unknown)', 'GET', `${C}/calendars/c_nope%40group.calendar.google.com`),
	call('events (none yet)', 'GET', `${EVENTS}?singleEvents=true&maxResults=50`),
	call(
		'create an event with an ID',
		'POST',
		EVENTS,
		meeting('2026-12-15T09:00:00Z', '2026-12-15T09:30:00Z', {
			id: 'teamsync20261215',
			summary: 'Team sync',
			description: 'Weekly sync of the team',
			location: 'Room 4',
			attendees: [{ email: 'ann@acme.test' }, { email: 'bob@acme.test' }],
			colorId: '5',
			transparency: 'opaque',
			visibility: 'private',
			reminders: { useDefault: false },
		}),
	),
	call(
		'create an event (offset time)',
		'POST',
		`${EVENTS}?sendUpdates=all`,
		meeting('2026-12-16T14:00:00+01:00', '2026-12-16T15:00:00+01:00', { summary: 'Interview' }),
		{
			mask: [EVENT_IDS],
			keep: (body, memo) => {
				memo.event =
					typeof body === 'object' && body !== null && 'id' in body ? body.id : undefined;
			},
		},
	),
	call('create an all-day event', 'POST', EVENTS, {
		id: 'holiday20261224',
		summary: 'Holiday',
		start: { date: '2026-12-24' },
		end: { date: '2026-12-25' },
		recurrence: [],
	}),
	call(
		'create an event with a used ID',
		'POST',
		EVENTS,
		meeting('2026-12-15T09:00:00Z', '2026-12-15T09:30:00Z', { id: 'teamsync20261215' }),
	),
	call('create an event without times', 'POST', EVENTS, { summary: 'No time' }),
	call('create an event without body', 'POST', EVENTS),
	call('get an event', 'GET', `${EVENTS}/teamsync20261215`),
	call(
		'get an event (generated ID)',
		'GET',
		({ memo }) => `${EVENTS}/${memoText(memo, 'event')}`,
		undefined,
		{
			mask: [EVENT_IDS],
		},
	),
	call('get an all-day event', 'GET', `${EVENTS}/holiday20261224`),
	call('get an unknown event', 'GET', `${EVENTS}/nope`),
	call(
		'events (node: get many)',
		'GET',
		`${EVENTS}?timeMin=${encodeURIComponent('2026-12-01T00:00:00Z')}&timeMax=${encodeURIComponent('2027-01-01T00:00:00Z')}&singleEvents=true&maxResults=50`,
		undefined,
		{ mask: [EVENT_IDS] },
	),
	call(
		'events in a time range',
		'GET',
		`${EVENTS}?timeMin=${encodeURIComponent('2026-12-15T09:15:00Z')}&timeMax=${encodeURIComponent('2026-12-24T00:00:00Z')}`,
		undefined,
		{ mask: [EVENT_IDS] },
	),
	call('events by query', 'GET', `${EVENTS}?q=SYNC&singleEvents=true`),
	call('events by iCalUID', 'GET', `${EVENTS}?iCalUID=holiday20261224%40google.com`),
	call('events by start time', 'GET', `${EVENTS}?orderBy=startTime&singleEvents=true`, undefined, {
		mask: [EVENT_IDS],
	}),
	call('events by start time without single events', 'GET', `${EVENTS}?orderBy=startTime`),
	call('events (page 1 of 2)', 'GET', `${EVENTS}?maxResults=2`, undefined, {
		mask: [EVENT_IDS],
		keep: (body, memo) => {
			memo.page =
				typeof body === 'object' && body !== null && 'nextPageToken' in body
					? body.nextPageToken
					: undefined;
		},
	}),
	call(
		'events (page 2 of 2)',
		'GET',
		({ memo }) => `${EVENTS}?maxResults=2&pageToken=${memoText(memo, 'page')}`,
		undefined,
		{ mask: [EVENT_IDS] },
	),
	call('update an event (node: patch the time)', 'PATCH', `${EVENTS}/teamsync20261215`, {
		start: { dateTime: '2026-12-15T10:00:00Z', timeZone: 'Europe/Berlin', date: null },
		end: { dateTime: '2026-12-15T10:45:00Z', timeZone: 'Europe/Berlin', date: null },
		summary: 'Team sync (moved)',
		attendees: [{ email: 'ann@acme.test' }],
	}),
	call(
		'update an event (node: make it all-day)',
		'PATCH',
		({ memo }) => `${EVENTS}/${memoText(memo, 'event')}`,
		{
			start: { date: '2026-12-17', dateTime: null },
			end: { date: '2026-12-18', dateTime: null },
		},
		{ mask: [EVENT_IDS] },
	),
	call('update an event (no change)', 'PATCH', `${EVENTS}/holiday20261224`, {}),
	call('update an unknown event', 'PATCH', `${EVENTS}/nope`, { summary: 'x' }),
	call('replace an event (PUT)', 'PUT', `${EVENTS}/holiday20261224`, {
		summary: 'Christmas Eve',
		location: 'Home',
		start: { date: '2026-12-24' },
		end: { date: '2026-12-26' },
	}),
	call('delete an event', 'DELETE', `${EVENTS}/teamsync20261215?sendUpdates=none`),
	call('delete an unknown event', 'DELETE', `${EVENTS}/nope`),
	call('get a deleted event', 'GET', `${EVENTS}/teamsync20261215`),
	call('events (after the delete)', 'GET', `${EVENTS}?singleEvents=true`, undefined, {
		mask: [EVENT_IDS],
	}),
	call('events (deleted too)', 'GET', `${EVENTS}?showDeleted=true`, undefined, {
		mask: [EVENT_IDS],
	}),
	call('events of an unknown calendar', 'GET', `${C}/calendars/nope%40example.com/events`),
	call('events with a bad method', 'DELETE', EVENTS),
	// Part 2 of the port: repeating events and free/busy.
	call(
		'create a repeating event',
		'POST',
		EVENTS,
		meeting('2026-12-14T08:00:00Z', '2026-12-14T08:15:00Z', {
			id: 'daily20261214',
			summary: 'Daily',
			recurrence: ['RRULE:FREQ=DAILY;COUNT=3'],
		}),
	),
	call('free/busy', 'POST', `${C}/freeBusy`, {
		timeMin: '2026-12-15T00:00:00Z',
		timeMax: '2026-12-16T00:00:00Z',
		items: [{ id: 'primary' }],
	}),
	call('unknown calendar path', 'GET', `${C}/nope`),
	call('no token', 'GET', `${C}/calendars/primary`, undefined, { noAuth: true }),
	call('bad token', 'GET', `${C}/calendars/primary`, undefined, {
		noAuth: true,
		headers: { authorization: 'Bearer ya29.bad' },
	}),
];
