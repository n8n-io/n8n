import { json } from '../../core/http';
import { notImplemented, type ServiceReply } from '../../core/service';
import type { GymResponse } from '../../core/types';

const CONTENT_TYPE = 'application/json; charset=UTF-8';

export function reply(
	status: number,
	body: unknown,
	eventType = 'google_calendar.request',
): ServiceReply {
	return { response: json(status, body, CONTENT_TYPE), eventType, ok: status < 400 };
}

/** `204 No Content`, with the content type that the reference Gym sends. */
export function noContent(eventType: string): ServiceReply {
	return { response: json(204, '', 'application/json'), eventType, ok: true };
}

/** An error of the Calendar API: the same message at the top and in `errors[0]`. */
export function apiError(status: number, reason: string, message: string): ServiceReply {
	return reply(status, {
		error: { code: status, message, errors: [{ domain: 'global', reason, message }] },
	});
}

export const badRequest = (message: string, reason = 'badRequest') =>
	apiError(400, reason, message);

export const notFound = (what: 'calendar' | 'event') =>
	apiError(404, 'notFound', `Not Found: ${what}`);

export const methodNotAllowed = () => apiError(405, 'methodNotAllowed', 'Method Not Allowed');

export function unauthorizedResponse(): GymResponse {
	const failure = apiError(401, 'authError', 'Invalid Credentials').response;
	failure.headers['www-authenticate'] =
		'Bearer realm="https://accounts.google.com/", error="invalid_token"';
	return failure;
}

/** A route of part 2 of the port, or of no part: n8n reports it as not simulated. */
export function notServed(path: string): ServiceReply {
	return notImplemented(
		'Google Calendar',
		`does not support ${path} yet. It supports the calendar list, calendars and events: list, get, create, update and delete, with times and all-day dates. Repeating events, free/busy and the token refresh are not supported yet`,
	);
}
