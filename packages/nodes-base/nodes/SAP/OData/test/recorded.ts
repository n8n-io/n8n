import { readFileSync } from 'node:fs';
import path from 'node:path';
import nock from 'nock';

export const HOST = 'https://sap.example.test';

type RecordedExchange = {
	request: {
		method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
		path: string;
		query: Record<string, string>;
		body?: nock.DataMatcherMap;
	};
	response: {
		status: number;
		headers: Record<string, string | string[]>;
		body: unknown;
	};
};

/** Reads a request and its answer recorded from an SAP system */
export function recorded(file: string): RecordedExchange {
	return JSON.parse(readFileSync(path.join(__dirname, file), 'utf8')) as RecordedExchange;
}

const sameQuery = (actual: URLSearchParams, expected: Record<string, string>) =>
	[...actual.keys()].length === Object.keys(expected).length &&
	Object.entries(expected).every(([key, value]) => actual.get(key) === value);

/**
 * Registers the recorded answer for exactly the recorded request: same method,
 * decoded path, query parameters and JSON body. Returns the interceptor so a
 * test can add header expectations. An optional exchange may stay unused:
 * the compiled node keeps a $metadata schema across test blocks.
 */
export function replay(
	exchange: RecordedExchange,
	headers: Record<string, string | RegExp> = {},
	optional = false,
) {
	const { request, response } = exchange;
	const matchesUri = (uri: string) => {
		const url = new URL(uri, HOST);
		return (
			decodeURIComponent(url.pathname) === request.path &&
			sameQuery(url.searchParams, request.query)
		);
	};
	let interceptor = nock(HOST)
		.intercept(matchesUri, request.method, request.body)
		.optionally(optional);
	for (const [name, value] of Object.entries(headers)) {
		interceptor = interceptor.matchHeader(name, value);
	}
	return interceptor.reply(
		response.status,
		response.body === '' ? undefined : (response.body as nock.Body),
		response.headers,
	);
}
