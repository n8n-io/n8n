/**
 * Unmocked: VectorStoreAzureAISearch.node.test.ts stubs the Azure SDK and can
 * only assert construction args. This file runs the real Azure pipeline
 * against a loopback server and checks that requests obey the egress filter
 * wired into the guarded HttpClient, and that the retry policy keeps its
 * stock semantics through the guarded client.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { lookup } from 'node:dns';
import { RestError } from '@azure/core-rest-pipeline';
import { AzureKeyCredential, SearchClient } from '@azure/search-documents';
import type { NodeEgressFilter } from 'n8n-workflow';

import {
	allowAllEgressFilter,
	blockAllEgressFilter,
	startLoopbackJsonServer,
} from '../__tests__/egress-fixtures';
import { createEgressGuardedHttpClient } from './egress-guarded-http-client';

/**
 * Reserves a loopback port and closes it again, so every connection to it is
 * refused. The Azure SDK treats that as a retryable system error.
 */
async function closedLoopbackPort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
	const port = (probe.address() as AddressInfo).port;
	await new Promise<void>((resolve) => probe.close(() => resolve()));
	return port;
}

/** An allow-all filter that counts every dispatched request, i.e. every attempt. */
function countingAllowAllFilter(counter: { count: number }): NodeEgressFilter {
	return {
		validateUrl: async () => {
			counter.count++;
			return { ok: true, result: undefined };
		},
		validateConnectionHost: () => ({ ok: true, result: undefined }),
		createSecureLookup: () => lookup,
		validateRedirectSync: () => {},
	};
}

describe('Azure AI Search requests and the egress filter', () => {
	let server: Awaited<ReturnType<typeof startLoopbackJsonServer>>;

	beforeEach(async () => {
		server = await startLoopbackJsonServer('{"value": []}');
	});

	afterEach(async () => {
		await server.close();
	});

	function clientFor(filter: NodeEgressFilter, maxRetries = 0) {
		return new SearchClient(
			`http://127.0.0.1:${server.port}`,
			'test-index',
			new AzureKeyCredential('test-api-key'),
			{
				httpClient: createEgressGuardedHttpClient(filter),
				allowInsecureConnection: true,
				retryOptions: { maxRetries },
			},
		);
	}

	it('sends requests from an allowed endpoint', async () => {
		const client = clientFor(allowAllEgressFilter);

		const document = await client.getDocument('test-doc-id');

		expect(document).toBeDefined();
		expect(server.requests).toBeGreaterThan(0);
	});

	it('refuses an endpoint the egress policy blocks', async () => {
		const client = clientFor(blockAllEgressFilter);

		await expect(client.getDocument('test-doc-id')).rejects.toThrow();
		expect(server.requests).toBe(0);
	});
});

describe('Azure AI Search retry policy through the guarded client', () => {
	function clientForUrl(url: string, filter: NodeEgressFilter) {
		return new SearchClient(url, 'test-index', new AzureKeyCredential('test-api-key'), {
			httpClient: createEgressGuardedHttpClient(filter),
			allowInsecureConnection: true,
			// Default retry options: 3 retries for retryable system errors
		});
	}

	it('retries a refused connection like the stock client', async () => {
		const port = await closedLoopbackPort();
		const counter = { count: 0 };
		const client = clientForUrl(`http://127.0.0.1:${port}`, countingAllowAllFilter(counter));

		// The refusal surfaces as a RestError with the errno code, which the
		// exponential retry strategy treats as a retryable system error
		await expect(client.getDocument('test-doc-id')).rejects.toMatchObject({
			name: RestError.name,
			code: 'ECONNREFUSED',
		});
		expect(counter.count).toBe(4);
	});

	it('fails fast on a host the egress policy blocks', async () => {
		const port = await closedLoopbackPort();
		const counter = { count: 0 };
		// One validateUrl call per attempt proves no retry happens
		const blockAllCounting: NodeEgressFilter = {
			...blockAllEgressFilter,
			validateUrl: async () => {
				counter.count++;
				return { ok: false, error: new Error('Blocked by egress policy') };
			},
		};
		const client = clientForUrl(`http://127.0.0.1:${port}`, blockAllCounting);

		// A policy refusal carries no errno code, so it lands on
		// REQUEST_SEND_ERROR, which the retry strategies do not retry
		await expect(client.getDocument('test-doc-id')).rejects.toMatchObject({
			name: RestError.name,
			code: RestError.REQUEST_SEND_ERROR,
		});
		expect(counter.count).toBe(1);
	});
});
