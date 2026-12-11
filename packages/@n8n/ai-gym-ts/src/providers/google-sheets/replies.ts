import { json } from '../../core/http';
import type { ServiceReply } from '../../core/service';
import { MAX_CELL } from './model';

const CONTENT_TYPE = 'application/json; charset=UTF-8';

const STATUS_NAMES: Record<number, string> = {
	400: 'INVALID_ARGUMENT',
	401: 'UNAUTHENTICATED',
	403: 'PERMISSION_DENIED',
	404: 'NOT_FOUND',
	409: 'ALREADY_EXISTS',
	429: 'RESOURCE_EXHAUSTED',
	501: 'UNIMPLEMENTED',
	503: 'UNAVAILABLE',
};

export function reply(status: number, body: unknown, ok = status < 400): ServiceReply {
	return { response: json(status, body, CONTENT_TYPE), eventType: 'google.request', ok };
}

export function apiError(status: number, reason: string, message: string): ServiceReply {
	return reply(status, {
		error: {
			code: status,
			message,
			status: STATUS_NAMES[status] ?? 'INTERNAL',
			errors: [{ message, domain: 'global', reason }],
		},
	});
}

export function invalid(message: string): ServiceReply {
	return apiError(400, 'invalid', message);
}

export function notFound(): ServiceReply {
	return apiError(404, 'notFound', 'Requested entity was not found.');
}

export function cellTooLong(): ServiceReply {
	return invalid(
		`Your input contains more than the maximum of ${MAX_CELL} bytes in a single cell. This is a limit of the gym. The real API accepts 50000 characters.`,
	);
}

/**
 * A path that this Gym does not serve: a 501, so n8n reports a gap of the simulator. The
 * `google` vendor of the reference Gym answers a path of another Google API without a `status` field.
 */
export function notImplemented(path: string, plain = false): ServiceReply {
	if (plain) {
		return reply(501, {
			error: {
				code: 501,
				message: 'Method not implemented.',
				errors: [
					{ domain: 'global', reason: 'notImplemented', message: 'Method not implemented.' },
				],
			},
		});
	}
	return apiError(
		501,
		'notImplemented',
		`Google Sheets in the test world does not support ${path} yet. It supports spreadsheets, their sheets and values, and the Drive file list.`,
	);
}

export function oauthError(status: number, code: string, description: string): ServiceReply {
	const failure = reply(status, { error: code, error_description: description });
	Object.assign(failure.response.headers, {
		'cache-control': 'no-cache, no-store, max-age=0, must-revalidate',
		pragma: 'no-cache',
	});
	return failure;
}

export function errorStatus(
	status: number,
	name: string,
	reason: string,
	message: string,
): ServiceReply {
	return reply(status, {
		error: {
			code: status,
			message,
			status: name,
			details: [
				{
					'@type': 'type.googleapis.com/google.rpc.ErrorInfo',
					reason,
					domain: 'googleapis.com',
					metadata: {
						service: 'sheets.googleapis.com',
						method: 'google.apps.sheets.v4.SpreadsheetsService',
					},
				},
			],
		},
	});
}

export function unauthorized(message: string): ServiceReply {
	const failure = errorStatus(401, 'UNAUTHENTICATED', 'ACCESS_TOKEN_TYPE_UNSUPPORTED', message);
	failure.response.headers['www-authenticate'] =
		'Bearer realm="https://accounts.google.com/", error="invalid_token"';
	return failure;
}
