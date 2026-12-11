import type { GymResponse } from './types';

/** A request after the Gym read its URL, headers and body. */
export interface ParsedRequest {
	method: string;
	host: string;
	path: string;
	query: URLSearchParams;
	headers: Record<string, string>;
	/** The body as text, as the service received it. Empty when the request has no body. */
	rawBody: string;
	/** The fields of a JSON object body or a form body. `undefined` for any other body. */
	fields: Record<string, unknown> | undefined;
	/** `true` when the body starts like JSON but does not parse. */
	invalidJson: boolean;
}

export const JSON_CONTENT_TYPE = 'application/json';

export type RequestTarget = Pick<ParsedRequest, 'method' | 'host' | 'path' | 'query' | 'headers'>;

export function json(
	statusCode: number,
	body: unknown,
	contentType: string = JSON_CONTENT_TYPE,
): GymResponse {
	return { statusCode, headers: { 'content-type': contentType }, body };
}

export function empty(statusCode: number): GymResponse {
	return { statusCode, headers: { 'content-type': JSON_CONTENT_TYPE }, body: '' };
}
