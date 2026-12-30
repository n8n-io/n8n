import { json } from '../../core/http';
import { notImplemented, type ServiceReply } from '../../core/service';

const STATUS_NAMES: Record<number, string> = {
	400: 'INVALID_ARGUMENT',
	401: 'UNAUTHENTICATED',
	403: 'PERMISSION_DENIED',
	404: 'NOT_FOUND',
	409: 'ABORTED',
};

const CREDENTIAL =
	'authentication credential. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.';
export const MISSING_CREDENTIAL = `Request is missing required ${CREDENTIAL}`;
export const INVALID_CREDENTIAL = `Request had invalid ${CREDENTIAL.replace('authentication credential', 'authentication credentials')}`;

export function reply(status: number, body: unknown, eventType = 'gmail.request'): ServiceReply {
	return {
		response: json(status, body, 'application/json; charset=UTF-8'),
		eventType,
		ok: status < 400,
	};
}

/** The error of a Google API: `error.errors[0]` has the reason, `error.status` the code name. */
export function apiError(status: number, reason: string, message: string, extra = {}) {
	const errors = [{ message, domain: 'global', reason, ...extra }];
	return reply(status, { error: { code: status, message, errors, status: STATUS_NAMES[status] } });
}

export const invalidArgument = (message: string) => apiError(400, 'invalidArgument', message);

export const notFound = () => apiError(404, 'notFound', 'Requested entity was not found.');

export function unauthorized(message: string): ServiceReply {
	const header = { location: 'Authorization', locationType: 'header' };
	const failure = apiError(401, 'authError', message, {
		...header,
		message: 'Invalid Credentials',
	});
	failure.response.headers['www-authenticate'] =
		'Bearer realm="https://accounts.google.com/", error="invalid_token"';
	return failure;
}

export function oauthReply(status: number, body: Record<string, unknown>): ServiceReply {
	const result = reply(status, body, 'gmail.token');
	result.response.headers['cache-control'] = 'no-cache, no-store, max-age=0, must-revalidate';
	result.response.headers.pragma = 'no-cache';
	return result;
}

export const oauthError = (status: number, error: string, error_description: string) =>
	oauthReply(status, { error, error_description });

/** A route that part 1 of the port does not serve: n8n blocks the call as not simulated. */
export const notServed = (method: string, path: string) =>
	notImplemented(
		'Gmail',
		`does not support ${method} ${path} yet. It supports sending messages, reading and listing them, labels, label changes on a message, and reading a thread`,
	);
