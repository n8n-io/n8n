import { createHash } from 'node:crypto';

import type { ParsedRequest } from '../../core/http';
import type { ServiceContext, ServiceDefinition, ServiceReply } from '../../core/service';
import { events } from './events';
import { googleCalendarProvider } from './index';
import { type Calendar, type CalendarEvent, decoded, EMAIL, KIND, SCOPE } from './model';
import { methodNotAllowed, notFound, notServed, reply, unauthorizedResponse } from './replies';
import { calendarSeedRecords } from './world';

/**
 * Google Calendar v3 (`www.googleapis.com/calendar/v3`), as in the reference Gym
 * (`google_calendar`). Part 1 of the port: the calendar list, calendars, and events with times
 * and all-day dates. The token refresh of the Google sign-in comes in part 2: n8n refreshes only
 * after a 401, and a token of the tenant stays valid.
 */
const SLUG = 'google-calendar';
/** The services whose tokens carry the calendar scope. */
const CALENDAR_TOKENS = [SLUG, 'google'];
const CONFERENCE_TYPES = ['eventHangout', 'eventNamedHangout', 'hangoutsMeet'];

const digest = (parts: string[], length: number) =>
	createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, length);

export const googleCalendar: ServiceDefinition = {
	slug: SLUG,
	hosts: googleCalendarProvider.services[0].hosts,
	tokenPrefix: 'ya29.gc_',
	seedRecords: calendarSeedRecords,

	mintCredential(context, token) {
		const tenant = context.tenantId;
		return {
			service: SLUG,
			token,
			email: EMAIL,
			client_id: `${BigInt(`0x${digest([tenant, 'client'], 10)}`)}-${digest([tenant, 'id'], 16)}.apps.googleusercontent.com`,
			client_secret: `GOCSPX-${digest([tenant, 'secret'], 24)}`,
			access_token: token,
			refresh_token: `1//0gc_${digest([tenant, EMAIL, 'refresh'], 40)}`,
			token_type: 'Bearer',
			expires_in: 3599,
			scope: SCOPE,
		};
	},

	handle(context, request) {
		const { method, path } = request;
		if (path !== '/calendar/v3' && !path.startsWith('/calendar/v3/')) return notServed(path);
		if (!authenticated(context, request)) {
			return { response: unauthorizedResponse(), eventType: '', ok: false };
		}
		const rest = path.slice('/calendar/v3'.length);
		if (rest === '/users/me/calendarList') {
			return method === 'GET' ? calendarList(context) : notServed(path);
		}
		if (rest.startsWith('/users/me/calendarList/')) {
			if (method !== 'GET') return notServed(path);
			const calendar = resolve(context, rest.slice('/users/me/calendarList/'.length));
			return calendar ? reply(200, listEntry(calendar)) : notFound('calendar');
		}
		if (!rest.startsWith('/calendars/')) return notServed(path);
		const tail = rest.slice('/calendars/'.length);
		const slash = tail.indexOf('/');
		const sub = slash < 0 ? '' : tail.slice(slash);
		if (sub !== '' && sub !== '/events' && !sub.startsWith('/events/')) return notServed(path);
		const calendar = resolve(context, slash < 0 ? tail : tail.slice(0, slash));
		if (!calendar) return notFound('calendar');
		if (sub !== '') return events(context, request, calendar, sub.slice('/events'.length), EMAIL);
		if (method === 'GET') return reply(200, calendarJson(calendar));
		// Insert, update, clear and delete of calendars come in part 2.
		return ['PUT', 'PATCH', 'DELETE'].includes(method) ? notServed(path) : methodNotAllowed();
	},

	replyWithoutTenant: unauthorizedResponse,

	stateView(context) {
		const calendars = context.store.list(KIND.calendar) as Calendar[];
		const all = context.store.list(KIND.event) as CalendarEvent[];
		return {
			service: SLUG,
			calendars: calendars.map(({ id, summary, owner, primary }) => ({
				id,
				summary,
				owner,
				primary,
			})),
			events: all.map(({ calendarId, id, summary, status }) => ({
				calendar_id: calendarId,
				id,
				summary,
				status,
			})),
		};
	},
};

/** A token that this tenant minted for a service with the calendar scope. */
function authenticated(context: ServiceContext, request: ParsedRequest): boolean {
	const header = request.headers.authorization ?? '';
	const token = header.startsWith('Bearer ')
		? header.slice(7).trim()
		: (request.query.get('access_token') ?? '');
	return token !== '' && CALENDAR_TOKENS.some((slug) => context.ownsToken(slug, token));
}

/** `primary`, the email of the account, or the ID of a calendar of the tenant. */
function resolve(context: ServiceContext, rawId: string): Calendar | undefined {
	let id = decoded(rawId)?.trim();
	if (id === '' || id?.toLowerCase() === 'primary') id = EMAIL;
	return id
		? (context.store.get(KIND.calendar, id.toLowerCase()) as Calendar | undefined)
		: undefined;
}

/** The calendars of the account. Hidden calendars come with calendar list writes, in part 2. */
function calendarList(context: ServiceContext): ServiceReply {
	const items = (context.store.list(KIND.calendar) as Calendar[])
		.filter((calendar) => calendar.owner.toLowerCase() === EMAIL)
		.slice(0, 64)
		.map(listEntry);
	return reply(200, { kind: 'calendar#calendarList', etag: '"sim"', items });
}

function calendarJson(calendar: Calendar) {
	return {
		kind: 'calendar#calendar',
		etag: calendar.id,
		id: calendar.id,
		summary: calendar.summary,
		timeZone: calendar.timeZone,
	};
}

function listEntry(calendar: Calendar) {
	return {
		...calendarJson(calendar),
		kind: 'calendar#calendarListEntry',
		accessRole: 'owner',
		primary: calendar.primary,
		selected: true,
		hidden: false,
		backgroundColor: '#9fe1e7',
		foregroundColor: '#000000',
		defaultReminders: [],
		conferenceProperties: { allowedConferenceSolutionTypes: CONFERENCE_TYPES },
	};
}
