import type { IExecuteFunctions, INode } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';
import { mock, mockDeep } from 'vitest-mock-extended';

import { githubApiRequest } from '../GenericFunctions';
import { pullRequestCache } from '../pull-request-cache';

const pullRequest = { number: 42, title: 'Update documentation', state: 'open' };

// NODE-5738: Scheduled reads must revalidate unchanged pull requests.
describe.each([
	{
		operation: 'pullRequest:get',
		endpoint: requestPath`/repos/test-owner/test-repo/pulls/42`,
		query: {},
		body: pullRequest,
	},
	{
		operation: 'repository:getPullRequests',
		endpoint: requestPath`/repos/test-owner/test-repo/pulls`,
		query: { state: 'open', per_page: 10 },
		body: [pullRequest],
	},
])('githubApiRequest conditional requests ($operation)', ({ endpoint, query, body }) => {
	const etag = 'W/"unchanged-pull-requests"';
	let conditionalHeaders: unknown[];
	let responseStatuses: number[];

	function createExecutionContext(hasEtag = true) {
		const context = mockDeep<IExecuteFunctions>();
		context.getNodeParameter.mockReturnValue('accessToken');
		context.getNode.mockReturnValue(
			mock<INode>({
				id: 'github-node',
				name: 'GitHub',
				credentials: { githubApi: { id: 'github-credential', name: 'GitHub' } },
			}),
		);
		context.getCredentials.mockResolvedValue({ server: 'https://api.github.com' });
		context.helpers.requestWithAuthentication.mockImplementation(
			async (_credentialType, options) => {
				const conditionalHeader = Object.entries(options.headers ?? {}).find(
					([name]) => name.toLowerCase() === 'if-none-match',
				)?.[1];
				conditionalHeaders.push(conditionalHeader);

				const statusCode = conditionalHeader === etag ? 304 : 200;
				responseStatuses.push(statusCode);
				const responseBody = statusCode === 304 ? '' : body;
				const response = { statusCode, headers: hasEtag ? { etag } : {}, body: responseBody };
				if (statusCode === 304 && !options.acceptedStatusCodes?.includes(statusCode)) {
					throw Object.assign(new Error('Not Modified'), { statusCode, response });
				}
				return options.resolveWithFullResponse ? response : responseBody;
			},
		);
		return context;
	}

	beforeEach(() => {
		pullRequestCache.clear();
		conditionalHeaders = [];
		responseStatuses = [];
	});

	it('should return the pull request data on the first read', async () => {
		const context = createExecutionContext();

		const result = await githubApiRequest.call(context, 'GET', endpoint, {}, query);

		expect(result).toEqual(body);
		expect(conditionalHeaders).toEqual([undefined]);
		expect(responseStatuses).toEqual([200]);
		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledWith(
			'githubApi',
			expect.objectContaining({
				method: 'GET',
				uri: expect.objectContaining({ value: `https://api.github.com${endpoint}` }),
				qs: query,
			}),
			{ preAuthenticationRetryStatusCode: 401 },
		);
	});

	it('should send the stored ETag on the next execution and return the body after a 304', async () => {
		const firstResult = await githubApiRequest.call(
			createExecutionContext(),
			'GET',
			endpoint,
			{},
			query,
		);
		expect(firstResult).toEqual(body);

		const nextResult = await githubApiRequest.call(
			createExecutionContext(),
			'GET',
			endpoint,
			{},
			query,
		);

		expect(conditionalHeaders).toEqual([undefined, etag]);
		expect(responseStatuses).toEqual([200, 304]);
		expect(nextResult).toEqual(body);
	});

	it('merges live 304 headers over cached headers when resolveWithFullResponse is true', async () => {
		const initialContext = createExecutionContext();
		initialContext.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 200,
			headers: {
				etag,
				'content-type': 'application/json',
				date: 'Tue, 01 Dec 2026 00:00:00 GMT',
				'x-ratelimit-remaining': '4998',
			},
			body,
		});

		await githubApiRequest.call(initialContext, 'GET', endpoint, {}, query, {
			resolveWithFullResponse: true,
		});

		const revalidationContext = createExecutionContext();
		revalidationContext.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 304,
			headers: {
				etag,
				link: '<https://api.github.com/repos/test-owner/test-repo/pulls?page=2>; rel="next"',
				date: 'Tue, 01 Dec 2026 00:01:00 GMT',
				'x-ratelimit-remaining': '4999',
				'x-github-request-id': 'live-request-id',
				'x-omitted-value': undefined,
			},
			body: '',
		});

		const nextResult = await githubApiRequest.call(
			revalidationContext,
			'GET',
			endpoint,
			{},
			query,
			{
				resolveWithFullResponse: true,
			},
		);

		expect(nextResult).toEqual({
			statusCode: 200,
			headers: {
				etag,
				'content-type': 'application/json',
				date: 'Tue, 01 Dec 2026 00:01:00 GMT',
				link: '<https://api.github.com/repos/test-owner/test-repo/pulls?page=2>; rel="next"',
				'x-ratelimit-remaining': '4999',
				'x-github-request-id': 'live-request-id',
			},
			body,
		});
	});

	it('persists merged headers and a live ETag from a 304 for later 304 responses', async () => {
		const updatedEtag = 'W/"unchanged-pull-requests-v2"';
		const updatedLink =
			'<https://api.github.com/repos/test-owner/test-repo/pulls?page=2>; rel="next"';

		const initialContext = createExecutionContext();
		initialContext.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 200,
			headers: {
				etag,
				'content-type': 'application/json',
			},
			body,
		});
		await githubApiRequest.call(initialContext, 'GET', endpoint, {}, query, {
			resolveWithFullResponse: true,
		});

		const firstRevalidationContext = createExecutionContext();
		firstRevalidationContext.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 304,
			headers: {
				etag: updatedEtag,
				link: updatedLink,
			},
			body: '',
		});
		await githubApiRequest.call(firstRevalidationContext, 'GET', endpoint, {}, query, {
			resolveWithFullResponse: true,
		});

		const secondRevalidationContext = createExecutionContext();
		secondRevalidationContext.helpers.requestWithAuthentication.mockImplementationOnce(
			async (_credentialType, options) => {
				conditionalHeaders.push(options.headers?.['If-None-Match']);
				return {
					statusCode: 304,
					headers: {},
					body: '',
				};
			},
		);

		const thirdResult = await githubApiRequest.call(
			secondRevalidationContext,
			'GET',
			endpoint,
			{},
			query,
			{
				resolveWithFullResponse: true,
			},
		);

		expect(conditionalHeaders).toEqual([updatedEtag]);
		expect(thirdResult).toEqual({
			statusCode: 200,
			headers: {
				etag: updatedEtag,
				'content-type': 'application/json',
				link: updatedLink,
			},
			body,
		});
	});

	it('updates cached metadata in place on 304 without re-inserting the body', async () => {
		const initialContext = createExecutionContext();
		initialContext.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 200,
			headers: {
				etag,
				date: 'Tue, 01 Dec 2026 00:00:00 GMT',
				'x-ratelimit-remaining': '4998',
			},
			body,
		});
		await githubApiRequest.call(initialContext, 'GET', endpoint, {}, query);

		const setSpy = vi.spyOn(pullRequestCache, 'set');
		const updateMetadataSpy = vi.spyOn(pullRequestCache, 'updateMetadata');

		const revalidationContext = createExecutionContext();
		revalidationContext.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 304,
			headers: {
				etag,
				date: 'Tue, 01 Dec 2026 00:01:00 GMT',
				'x-ratelimit-remaining': '4999',
			},
			body: '',
		});
		const nextResult = await githubApiRequest.call(revalidationContext, 'GET', endpoint, {}, query);

		expect(nextResult).toEqual(body);
		expect(setSpy).not.toHaveBeenCalled();
		expect(updateMetadataSpy).toHaveBeenCalledTimes(1);
		setSpy.mockRestore();
		updateMetadataSpy.mockRestore();
	});

	it('keeps reusable responses after many responses without ETags', async () => {
		await githubApiRequest.call(createExecutionContext(), 'GET', endpoint, {}, query);

		for (let page = 1; page <= 100; page++) {
			await githubApiRequest.call(
				createExecutionContext(false),
				'GET',
				endpoint,
				{},
				{
					...query,
					page,
				},
			);
		}
		expect(pullRequestCache.size).toBe(1);
		conditionalHeaders = [];
		responseStatuses = [];

		expect(
			await githubApiRequest.call(createExecutionContext(), 'GET', endpoint, {}, query),
		).toEqual(body);
		expect(conditionalHeaders).toEqual([etag]);
		expect(responseStatuses).toEqual([304]);
	});

	it('fetches an evicted response and still revalidates a recent response', async () => {
		for (let page = 0; page <= 100; page++) {
			await githubApiRequest.call(
				createExecutionContext(),
				'GET',
				endpoint,
				{},
				{ ...query, page },
			);
		}
		conditionalHeaders = [];
		responseStatuses = [];

		for (const page of [0, 100]) {
			const result = await githubApiRequest.call(
				createExecutionContext(),
				'GET',
				endpoint,
				{},
				{
					...query,
					page,
				},
			);
			expect(result).toEqual(body);
		}

		expect(conditionalHeaders).toEqual([undefined, etag]);
		expect(responseStatuses).toEqual([200, 304]);
	});
});
