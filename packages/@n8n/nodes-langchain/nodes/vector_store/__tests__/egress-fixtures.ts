/**
 * Shared fixtures for the vector-store egress regression tests.
 *
 * `createSecureLookup` must be a function RETURNING a lookup: an egress
 * filter is consulted once per dispatcher build, and the returned lookup
 * once per connect. Writing the lookup itself as the property makes
 * `createSecureLookup()` invoke the lookup with no arguments instead.
 */
import { lookup } from 'node:dns';
import { createServer } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import type { NodeEgressFilter } from 'n8n-workflow';

export const BLOCKED = 'Blocked by egress policy';

/** An egress filter that allows every target, like the runtime one does on an unprotected instance. */
export const allowAllEgressFilter: NodeEgressFilter = {
	validateUrl: async () => ({ ok: true, result: undefined }),
	validateConnectionHost: () => ({ ok: true, result: undefined }),
	createSecureLookup: () => lookup,
	validateRedirectSync: () => {},
};

/** A lookup that refuses every resolution, for the connect-time layer of the filter. */
const blockingLookup = ((_hostname: string, _options: unknown, callback: unknown) =>
	(callback as (error: Error) => void)(new Error(BLOCKED))) as unknown as LookupFunction;

/** An egress filter whose policy refuses every target. */
export const blockAllEgressFilter: NodeEgressFilter = {
	validateUrl: async () => ({ ok: false, error: new Error(BLOCKED) }),
	validateConnectionHost: () => ({ ok: false, error: new Error(BLOCKED) }),
	createSecureLookup: () => blockingLookup,
	validateRedirectSync: () => {
		throw new Error(BLOCKED);
	},
};

export interface LoopbackServer {
	port: number;
	requests: number;
	close: () => Promise<void>;
}

/**
 * Starts a loopback JSON HTTP server that counts every request it serves.
 * The response body is caller-chosen so each SDK sees the shape it parses.
 */
export async function startLoopbackJsonServer(responseBody: string): Promise<LoopbackServer> {
	const requests = { count: 0 };
	const http = createServer((_req, res) => {
		requests.count++;
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(responseBody);
	});
	await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
	const port = (http.address() as AddressInfo).port;
	return {
		get port() {
			return port;
		},
		get requests() {
			return requests.count;
		},
		close: async () => await new Promise<void>((resolve) => http.close(() => resolve())),
	};
}
