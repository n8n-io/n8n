import { HttpResponseSizeLimitError, type OutboundHttp } from '@n8n/backend-network';
import { createFakeOutboundHttp } from '@n8n/backend-network/testing';

import { ModelCatalogFetcher } from '../model-catalog-fetcher';

const BASE = 'https://catalog.example.com';
const REVISION = '0123456789abcdef';

// vitest's `vi.fn` type is wider than the factory type of the fake.
const mockFn = vi.fn as unknown as Parameters<typeof createFakeOutboundHttp>[1];

/** A client whose single request fails with `error`. */
const failingHttp = (error: unknown) => {
	const request = vi.fn().mockRejectedValue(error);
	return { outboundHttp: { requests: () => ({ request }) } as unknown as OutboundHttp, request };
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe('ModelCatalogFetcher', () => {
	it('keeps the default SSRF policy of the instance', () => {
		const { outboundHttp, requests } = createFakeOutboundHttp([], mockFn);

		new ModelCatalogFetcher(outboundHttp);

		expect(requests).toHaveBeenCalledTimes(1);
		expect(requests.mock.calls[0][0]?.useDefaultSsrfPolicy).toBeUndefined();
	});

	it('gets the pointer with fixed limits and no redirects', async () => {
		const { outboundHttp, httpRequest } = createFakeOutboundHttp(
			[{ pathname: '/v1/current', body: `{"revision":"${REVISION}"}` }],
			mockFn,
		);

		const result = await new ModelCatalogFetcher(outboundHttp).fetchPointer(BASE);

		expect(result).toEqual({ ok: true, value: `{"revision":"${REVISION}"}` });
		expect(httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'GET',
				url: `${BASE}/v1/current`,
				encoding: 'text',
				timeout: 5_000,
				maxResponseBodyBytes: 1024,
				disableFollowRedirect: true,
				abortSignal: expect.any(AbortSignal),
			}),
		);
	});

	it('gets the catalog of a revision with the catalog limits', async () => {
		const { outboundHttp, httpRequest } = createFakeOutboundHttp(
			[{ pathname: `/v1/revisions/${REVISION}/catalog.json`, body: '{}' }],
			mockFn,
		);

		const result = await new ModelCatalogFetcher(outboundHttp).fetchCatalog(BASE, REVISION);

		expect(result).toEqual({ ok: true, value: '{}' });
		expect(httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				url: `${BASE}/v1/revisions/${REVISION}/catalog.json`,
				timeout: 30_000,
				maxResponseBodyBytes: 16 * 1024 * 1024,
				disableFollowRedirect: true,
			}),
		);
	});

	it.each([
		['with a path', 'https://mirror.example.com/catalog'],
		['with a path and a trailing slash', 'https://mirror.example.com/catalog/'],
	])('keeps a base URL %s', async (_name, baseUrl) => {
		const { outboundHttp, httpRequest } = createFakeOutboundHttp(
			[{ pathname: '/catalog/v1/current', body: '{}' }],
			mockFn,
		);

		await new ModelCatalogFetcher(outboundHttp).fetchPointer(baseUrl);

		expect(httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({ url: 'https://mirror.example.com/catalog/v1/current' }),
		);
	});

	it.each([
		['an HTTP error', { status: 404 }, 'v1/current: HTTP 404'],
		['a network error', { networkError: 'ECONNREFUSED' as const }, 'v1/current: ECONNREFUSED'],
		[
			'a body that is not text',
			{ body: { revision: REVISION } },
			'v1/current: the body is not text',
		],
	])('returns a reason for %s', async (_name, route, reason) => {
		const { outboundHttp } = createFakeOutboundHttp(
			[{ pathname: '/v1/current', ...route }],
			mockFn,
		);

		await expect(new ModelCatalogFetcher(outboundHttp).fetchPointer(BASE)).resolves.toEqual({
			ok: false,
			reason,
		});
	});

	it('returns a reason for a response that is too large', async () => {
		const { outboundHttp } = failingHttp(new HttpResponseSizeLimitError(1024));

		await expect(new ModelCatalogFetcher(outboundHttp).fetchPointer(BASE)).resolves.toEqual({
			ok: false,
			reason: 'v1/current: the response is too large',
		});
	});

	it('returns a reason when the deadline ends the request', async () => {
		vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
		const { outboundHttp } = failingHttp(new Error('canceled'));

		await expect(new ModelCatalogFetcher(outboundHttp).fetchPointer(BASE)).resolves.toEqual({
			ok: false,
			reason: 'v1/current: timed out',
		});
	});

	it('returns a reason for an error without a code', async () => {
		const { outboundHttp } = failingHttp('not an error');

		await expect(new ModelCatalogFetcher(outboundHttp).fetchPointer(BASE)).resolves.toEqual({
			ok: false,
			reason: 'v1/current: the request failed',
		});
	});
});
