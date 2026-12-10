import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import jwt from 'jsonwebtoken';
import { getRequestHelperFunctions } from 'n8n-core/dist/execution-engine/node-execution-context/utils/request-helper-functions';
import type {
	ICredentialDataDecryptedObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INode,
	INodeParameters,
	IWorkflowExecuteAdditionalData,
	JsonObject,
	Workflow,
} from 'n8n-workflow';
import { NodeApiError, requestPath } from 'n8n-workflow';
import nock from 'nock';
import { mock, mockDeep } from 'vitest-mock-extended';

import { GithubAppApi } from '../../../credentials/GithubAppApi.credentials';
import { githubApiRequest } from '../GenericFunctions';
import { Github } from '../Github.node';
import { PULL_REQUEST_CACHE_MAX_ENTRY_BYTES, pullRequestCache } from '../pull-request-cache';

const server = 'https://api.github.com';
const endpoint = '/repos/test-owner/test-repo/pulls';
const pullRequest = { number: 42, title: 'Update documentation', state: 'open' };
const etag = 'W/"pull-request-v1"';

describe('GitHub conditional pull request reads', () => {
	function createContext(parameters: INodeParameters = {}, credentialId = 'github-credential') {
		const context = mockDeep<IExecuteFunctions>();
		const params: INodeParameters = {
			authentication: 'accessToken',
			resource: 'pullRequest',
			operation: 'get',
			owner: 'test-owner',
			repository: 'test-repo',
			pullRequestNumber: 42,
			getRepositoryPullRequestsFilters: {},
			returnAll: false,
			limit: 10,
			...parameters,
		};
		context.getNodeParameter.mockImplementation((name, _index, fallback) =>
			Object.prototype.hasOwnProperty.call(params, name) ? params[name] : fallback,
		);
		context.getNode.mockReturnValue(
			mock<INode>({
				name: 'GitHub',
				credentials: { githubApi: { id: credentialId, name: 'GitHub' } },
			}),
		);
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getCredentials.mockResolvedValue({ server });
		context.helpers.returnJsonArray.mockImplementation((data) =>
			(Array.isArray(data) ? data : [data]).map((json) => ({ json })),
		);
		context.helpers.constructExecutionMetaData.mockImplementation((data, { itemData }) =>
			data.map((item) => ({ ...item, pairedItem: itemData })),
		);
		const client = Container.get(OutboundHttp).requests({ useDefaultSsrfPolicy: 'unsafe' });
		context.helpers.requestWithAuthentication.mockImplementation(async (_type, options) => {
			try {
				return await client.requestLegacy({
					...options,
					uri: options.uri === undefined ? undefined : String(options.uri),
					url: options.url === undefined ? undefined : String(options.url),
				});
			} catch (error) {
				throw new NodeApiError(context.getNode(), error as JsonObject);
			}
		});
		return context;
	}

	async function execute(parameters: INodeParameters = {}) {
		return await new Github().execute.call(createContext(parameters));
	}

	function useGitHubAppAuthentication(
		context: ReturnType<typeof createContext>,
		workflowId = 'workflow-id',
	) {
		const credentials: ICredentialDataDecryptedObject = {
			server,
			appId: '123',
			installationId: '456',
			privateKey: 'test-key',
			accessToken: 'stored-token',
		};
		const node = context.getNode();
		node.credentials = { githubAppApi: { id: 'app-credential', name: 'GitHub App' } };
		const getNodeParameter = context.getNodeParameter.getMockImplementation()!;
		context.getNodeParameter.mockImplementation((name, index, fallback) =>
			name === 'authentication' ? 'githubAppApi' : getNodeParameter(name, index, fallback),
		);
		context.getCredentials.mockResolvedValue(credentials);
		const additionalData = mockDeep<IWorkflowExecuteAdditionalData>();
		additionalData.evalLlmMockHandler = undefined;
		additionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		const credentialWrites = vi.fn();
		const app = new GithubAppApi();
		additionalData.credentialsHelper.preAuthentication.mockImplementation(
			async (requestContext, data, _type, _node, credentialsExpired) => {
				if (data.accessToken && !credentialsExpired) return undefined;
				const updated = await app.preAuthentication.call(requestContext, data);
				credentialWrites(updated);
				return updated;
			},
		);
		additionalData.credentialsHelper.authenticate.mockImplementation(
			async (data, _type, options) => ({
				...(options as IHttpRequestOptions),
				headers: { ...options.headers, Authorization: `Bearer ${data.accessToken}` },
			}),
		);
		const helpers = getRequestHelperFunctions(
			mock<Workflow>({ id: workflowId }),
			node,
			additionalData,
		);
		context.helpers.httpRequest.mockImplementation(helpers.httpRequest);
		context.helpers.requestWithAuthentication.mockImplementation(helpers.requestWithAuthentication);
		return {
			credentialWrites,
			preAuthentication: additionalData.credentialsHelper.preAuthentication,
			runHook: additionalData.hooks!.runHook,
		};
	}

	function useGitHubOAuth2Authentication(
		context: ReturnType<typeof createContext>,
		workflowId = 'workflow-id',
	) {
		const credentials: ICredentialDataDecryptedObject = {
			server,
			grantType: 'authorizationCode',
			clientId: 'oauth2-client-id',
			clientSecret: 'oauth2-client-secret',
			accessTokenUrl: 'https://github.com/login/oauth/access_token',
			authentication: 'header',
			oauthTokenData: {
				access_token: 'oauth2-access-token',
				refresh_token: 'oauth2-refresh-token',
				token_type: 'Bearer',
			},
		};
		const node = context.getNode();
		node.credentials = { githubOAuth2Api: { id: 'oauth2-credential', name: 'GitHub OAuth2' } };
		const getNodeParameter = context.getNodeParameter.getMockImplementation()!;
		context.getNodeParameter.mockImplementation((name, index, fallback) =>
			name === 'authentication' ? 'oAuth2' : getNodeParameter(name, index, fallback),
		);
		context.getCredentials.mockResolvedValue(credentials);
		const additionalData = mockDeep<IWorkflowExecuteAdditionalData>();
		additionalData.evalLlmMockHandler = undefined;
		additionalData.ssrfBridge = undefined;
		additionalData.credentialsHelper.getParentTypes.mockImplementation((type) =>
			type === 'githubOAuth2Api' ? ['oAuth2Api'] : [],
		);
		additionalData.credentialsHelper.runPreAuthentication.mockResolvedValue(undefined);
		additionalData.credentialsHelper.getDecrypted.mockResolvedValue(credentials);
		const helpers = getRequestHelperFunctions(
			mock<Workflow>({ id: workflowId }),
			node,
			additionalData,
		);
		context.helpers.request.mockImplementation(helpers.request);
		context.helpers.requestWithAuthentication.mockImplementation(helpers.requestWithAuthentication);
		return {
			updateCredentialsOauthTokenData:
				additionalData.credentialsHelper.updateCredentialsOauthTokenData,
			runHook: additionalData.hooks!.runHook,
		};
	}

	beforeEach(() => {
		pullRequestCache.clear();
	});

	afterEach(() => {
		const pending = nock.pendingMocks();
		nock.cleanAll();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		expect(pending).toEqual([]);
	});

	it.each([
		{ resource: 'pullRequest', operation: 'get', path: `${endpoint}/42`, body: pullRequest },
		{ resource: 'repository', operation: 'getPullRequests', path: endpoint, body: [pullRequest] },
	])(
		'revalidates $resource:$operation across executions and workflows without refreshing credentials or touching static data',
		async ({ resource, operation, path, body }) => {
			const firstContext = createContext({ resource, operation });
			const firstAuth = useGitHubAppAuthentication(firstContext, 'workflow-a');
			nock(server)
				.matchHeader('authorization', 'Bearer stored-token')
				.get(path)
				.query(true)
				.reply(200, body, { ETag: etag });

			const firstOutput = await new Github().execute.call(firstContext);
			expect(firstOutput[0].map((item) => item.json)).toEqual([pullRequest]);
			expect(firstAuth.runHook).toHaveBeenCalledExactlyOnceWith('nodeFetchedData', [
				'workflow-a',
				firstContext.getNode(),
			]);
			expect(firstContext.getWorkflowStaticData).not.toHaveBeenCalled();

			// Same workflow revalidation
			firstAuth.preAuthentication.mockClear();
			nock(server)
				.matchHeader('authorization', 'Bearer stored-token')
				.matchHeader('if-none-match', etag)
				.get(path)
				.query(true)
				.reply(304);

			expect(await new Github().execute.call(firstContext)).toEqual(firstOutput);
			expect(firstAuth.preAuthentication).toHaveBeenCalledExactlyOnceWith(
				expect.anything(),
				expect.anything(),
				'githubAppApi',
				firstContext.getNode(),
				false,
			);
			expect(firstAuth.credentialWrites).not.toHaveBeenCalled();
			expect(firstAuth.runHook).toHaveBeenCalledTimes(2);

			// Another workflow sharing the credential still records its first data fetch on 304
			const secondContext = createContext({ resource, operation });
			const secondAuth = useGitHubAppAuthentication(secondContext, 'workflow-b');
			nock(server)
				.matchHeader('authorization', 'Bearer stored-token')
				.matchHeader('if-none-match', etag)
				.get(path)
				.query(true)
				.reply(304);

			expect(await new Github().execute.call(secondContext)).toEqual(firstOutput);
			expect(secondAuth.runHook).toHaveBeenCalledExactlyOnceWith('nodeFetchedData', [
				'workflow-b',
				secondContext.getNode(),
			]);
			expect(secondAuth.preAuthentication).toHaveBeenCalledTimes(1);
			expect(secondAuth.credentialWrites).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ resource: 'pullRequest', operation: 'get', path: `${endpoint}/42`, body: pullRequest },
		{ resource: 'repository', operation: 'getPullRequests', path: endpoint, body: [pullRequest] },
	])(
		'revalidates cached $resource:$operation responses over OAuth2 without refreshing the token',
		async ({ resource, operation, path, body }) => {
			const context = createContext({ resource, operation });
			const { updateCredentialsOauthTokenData, runHook } = useGitHubOAuth2Authentication(context);
			nock(server)
				.matchHeader('authorization', 'Bearer oauth2-access-token')
				.get(path)
				.query(true)
				.reply(200, body, { ETag: etag });
			const firstOutput = await new Github().execute.call(context);

			nock(server)
				.matchHeader('authorization', 'Bearer oauth2-access-token')
				.matchHeader('if-none-match', etag)
				.get(path)
				.query(true)
				.reply(304);

			expect(await new Github().execute.call(context)).toEqual(firstOutput);
			expect(context.helpers.request).toHaveBeenCalledTimes(2);
			expect(updateCredentialsOauthTokenData).not.toHaveBeenCalled();
			expect(runHook).toHaveBeenCalledTimes(2);
		},
	);

	it('refreshes expired GitHub App and OAuth2 tokens after a 401 and revalidates cached data', async () => {
		for (const envVar of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
			vi.stubEnv(envVar, '');
		}
		vi.spyOn(jwt, 'sign').mockImplementation(() => 'test-app-jwt');

		// GitHub App 401 -> refresh -> 304
		const appContext = createContext();
		const { credentialWrites } = useGitHubAppAuthentication(appContext);
		nock(server).get(`${endpoint}/42`).reply(200, pullRequest, { ETag: etag });
		const appOutput = await new Github().execute.call(appContext);

		nock(server)
			.matchHeader('authorization', 'Bearer stored-token')
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(401, { message: 'Token expired' });
		nock(server)
			.matchHeader('authorization', 'Bearer test-app-jwt')
			.post('/app/installations/456/access_tokens')
			.reply(201, { token: 'refreshed-token' });
		nock(server)
			.matchHeader('authorization', 'Bearer refreshed-token')
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(304);

		expect(await new Github().execute.call(appContext)).toEqual(appOutput);
		expect(credentialWrites).toHaveBeenCalledTimes(1);

		// OAuth2 401 -> refresh -> 304
		const oauthContext = createContext();
		const { updateCredentialsOauthTokenData } = useGitHubOAuth2Authentication(oauthContext);
		nock(server)
			.matchHeader('authorization', 'Bearer oauth2-access-token')
			.get(`${endpoint}/42`)
			.reply(200, pullRequest, { ETag: etag });
		const oauthOutput = await new Github().execute.call(oauthContext);

		nock(server)
			.matchHeader('authorization', 'Bearer oauth2-access-token')
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(401, { message: 'Bad credentials' });
		nock('https://github.com')
			.post('/login/oauth/access_token', {
				grant_type: 'refresh_token',
				refresh_token: 'oauth2-refresh-token',
			})
			.reply(200, {
				access_token: 'refreshed-oauth2-token',
				refresh_token: 'oauth2-refresh-token',
				token_type: 'Bearer',
			});
		nock(server)
			.matchHeader('authorization', 'Bearer refreshed-oauth2-token')
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(304);

		expect(await new Github().execute.call(oauthContext)).toEqual(oauthOutput);
		expect(updateCredentialsOauthTokenData).toHaveBeenCalledTimes(1);
	});

	it('handles pagination Link fallback, additions, removals, and persistence across 304 responses', async () => {
		const params = {
			resource: 'repository',
			operation: 'getPullRequests',
			returnAll: true,
			getRepositoryPullRequestsFilters: { direction: 'asc' },
		};
		const pr2 = { ...pullRequest, number: 43 };
		const pr3 = { ...pullRequest, number: 44 };
		const pageLink = (page: number, rel: string) =>
			`<${server}${endpoint}?direction=asc&per_page=100&page=${page}>; rel="${rel}"`;

		// Initial 2-page fetch
		nock(server)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 1 })
			.reply(200, [pullRequest], { ETag: etag, Link: pageLink(2, 'next') })
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 2 })
			.reply(200, [pr2], { ETag: '"page-2"', Link: pageLink(1, 'prev') });
		expect((await execute(params))[0].map((item) => item.json)).toEqual([pullRequest, pr2]);

		// Page 1 304 omits Link (uses cached Link); Page 2 304 adds page 3
		nock(server)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 1 })
			.matchHeader('if-none-match', etag)
			.reply(304)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 2 })
			.matchHeader('if-none-match', '"page-2"')
			.reply(304, '', {
				ETag: '"page-2"',
				Link: `${pageLink(1, 'prev')}, ${pageLink(3, 'next')}`,
			})
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 3 })
			.reply(200, [pr3], { ETag: '"page-3"', Link: pageLink(2, 'prev') });
		expect((await execute(params))[0].map((item) => item.json)).toEqual([pullRequest, pr2, pr3]);

		// Subsequent 304s omit Link -> persisted page-2 next Link is still followed
		nock(server)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 1 })
			.matchHeader('if-none-match', etag)
			.reply(304)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 2 })
			.matchHeader('if-none-match', '"page-2"')
			.reply(304)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 3 })
			.matchHeader('if-none-match', '"page-3"')
			.reply(304);
		expect((await execute(params))[0].map((item) => item.json)).toEqual([pullRequest, pr2, pr3]);

		// Page 2 304 drops next Link -> stops paginating and persists the removal
		nock(server)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 1 })
			.matchHeader('if-none-match', etag)
			.reply(304)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 2 })
			.matchHeader('if-none-match', '"page-2"')
			.reply(304, '', { ETag: '"page-2"', Link: pageLink(1, 'prev') });
		expect((await execute(params))[0].map((item) => item.json)).toEqual([pullRequest, pr2]);

		nock(server)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 1 })
			.matchHeader('if-none-match', etag)
			.reply(304)
			.get(endpoint)
			.query({ direction: 'asc', per_page: 100, page: 2 })
			.matchHeader('if-none-match', '"page-2"')
			.reply(304);
		expect((await execute(params))[0].map((item) => item.json)).toEqual([pullRequest, pr2]);
	});

	it('updates ETag on 304, isolates output mutations, replaces on changed 200, and clears when ETag is absent', async () => {
		const refreshedEtag = 'W/"pull-request-v1-refreshed"';
		const updated = { ...pullRequest, title: 'Updated title' };

		nock(server).get(`${endpoint}/42`).reply(200, pullRequest, { ETag: etag });
		const firstOutput = await execute();
		firstOutput[0][0].json.title = 'Mutated downstream';

		// 304 returns fresh ETag and unmutated cached body
		nock(server)
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(304, '', { ETag: refreshedEtag });
		const revalidated = await execute();
		expect(revalidated[0][0].json).toEqual(pullRequest);
		revalidated[0][0].json.title = 'Mutated again';

		// Next request sends refreshedEtag; changed 200 replaces cache
		nock(server)
			.matchHeader('if-none-match', refreshedEtag)
			.get(`${endpoint}/42`)
			.reply(200, updated, { ETag: '"v2"' });
		expect((await execute())[0][0].json).toEqual(updated);

		// 304 confirms updated body is cached under "v2"
		nock(server).matchHeader('if-none-match', '"v2"').get(`${endpoint}/42`).reply(304);
		expect((await execute())[0][0].json).toEqual(updated);

		// 200 without ETag clears cache so next read omits If-None-Match
		nock(server).matchHeader('if-none-match', '"v2"').get(`${endpoint}/42`).reply(200, updated);
		await execute();
		expect(pullRequestCache.size).toBe(0);

		nock(server, { badheaders: ['if-none-match'] })
			.get(`${endpoint}/42`)
			.reply(200, updated);
		expect((await execute())[0][0].json).toEqual(updated);
	});

	it('merges live 304 headers over cached headers and updates metadata in place', async () => {
		const context = createContext();
		context.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 200,
			headers: {
				etag,
				'content-type': 'application/json',
				date: 'Tue, 01 Dec 2026 00:00:00 GMT',
				'x-ratelimit-remaining': '4998',
			},
			body: pullRequest,
		});
		const prEndpoint = requestPath`/repos/test-owner/test-repo/pulls/42`;
		await githubApiRequest.call(
			context,
			'GET',
			prEndpoint,
			{},
			{},
			{ resolveWithFullResponse: true },
		);

		const setSpy = vi.spyOn(pullRequestCache, 'set');
		const updateMetadataSpy = vi.spyOn(pullRequestCache, 'updateMetadata');

		context.helpers.requestWithAuthentication.mockResolvedValueOnce({
			statusCode: 304,
			headers: {
				etag,
				date: 'Tue, 01 Dec 2026 00:01:00 GMT',
				'x-ratelimit-remaining': '4999',
				'x-omitted-value': undefined,
			},
			body: '',
		});

		const result = await githubApiRequest.call(
			context,
			'GET',
			prEndpoint,
			{},
			{},
			{ resolveWithFullResponse: true },
		);

		expect(result).toEqual({
			statusCode: 200,
			headers: {
				etag,
				'content-type': 'application/json',
				date: 'Tue, 01 Dec 2026 00:01:00 GMT',
				'x-ratelimit-remaining': '4999',
			},
			body: pullRequest,
		});
		expect(setSpy).not.toHaveBeenCalled();
		expect(updateMetadataSpy).toHaveBeenCalledTimes(1);
	});

	it('does not let an older 304 overwrite a newer cached 200 entry', async () => {
		const updated = { ...pullRequest, title: 'Updated concurrently' };
		nock(server).get(`${endpoint}/42`).reply(200, pullRequest, { ETag: etag });
		await execute();

		let resolveSlow304!: () => void;
		const slow304Gate = new Promise<void>((resolve) => {
			resolveSlow304 = resolve;
		});

		const slowContext = createContext();
		const originalRequest = slowContext.helpers.requestWithAuthentication.getMockImplementation()!;
		slowContext.helpers.requestWithAuthentication.mockImplementationOnce(async (type, options) => {
			await slow304Gate;
			return await originalRequest(type, options);
		});

		nock(server)
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(200, updated, { ETag: '"v2"' });

		const slowRead = new Github().execute.call(slowContext);
		expect((await execute())[0][0].json).toEqual(updated);

		nock(server)
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(304, '', { ETag: 'W/"stale-v1"' });
		resolveSlow304();
		expect((await slowRead)[0][0].json).toEqual(pullRequest);

		nock(server).matchHeader('if-none-match', '"v2"').get(`${endpoint}/42`).reply(304);
		expect((await execute())[0][0].json).toEqual(updated);
	});

	it.each(['credential', 'server', 'endpoint', 'filter'])(
		'keeps cache entries separate by %s',
		async (variant) => {
			if (variant === 'filter') {
				const params = { resource: 'repository', operation: 'getPullRequests' };
				nock(server)
					.get(endpoint)
					.query({ state: 'open', per_page: 10 })
					.reply(200, [pullRequest], { ETag: etag });
				await execute({ ...params, getRepositoryPullRequestsFilters: { state: 'open' } });

				nock(server, { badheaders: ['if-none-match'] })
					.get(endpoint)
					.query({ state: 'closed', per_page: 10 })
					.reply(200, []);
				expect(
					await execute({ ...params, getRepositoryPullRequestsFilters: { state: 'closed' } }),
				).toEqual([[]]);
				return;
			}

			nock(server).get(`${endpoint}/42`).reply(200, pullRequest, { ETag: etag });
			await execute();

			const context = createContext(
				variant === 'endpoint' ? { pullRequestNumber: 43 } : {},
				variant === 'credential' ? 'another-credential' : undefined,
			);
			const nextServer = variant === 'server' ? 'https://github.example.com/api/v3' : server;
			context.getCredentials.mockResolvedValue({ server: nextServer });
			nock(nextServer, { badheaders: ['if-none-match'] })
				.get(`${endpoint}/${variant === 'endpoint' ? 43 : 42}`)
				.reply(200, pullRequest);

			expect((await new Github().execute.call(context))[0][0].json).toEqual(pullRequest);
		},
	);

	it.each([401, 403, 404, 500])('still reports HTTP %s after a cached read', async (statusCode) => {
		nock(server).get(`${endpoint}/42`).reply(200, pullRequest, { ETag: etag });
		await execute();
		nock(server)
			.matchHeader('if-none-match', etag)
			.get(`${endpoint}/42`)
			.reply(statusCode, { message: 'Request failed' });

		await expect(execute()).rejects.toMatchObject({ httpCode: String(statusCode) });
	});

	it.each(['getDiff', 'getPatch'])('bypasses cache for raw %s responses', async (operation) => {
		nock(server).get(`${endpoint}/42`).reply(200, pullRequest, { ETag: etag });
		await execute();
		const format = operation === 'getDiff' ? 'diff' : 'patch';
		nock(server, { badheaders: ['if-none-match'] })
			.matchHeader('accept', `application/vnd.github.v3.${format}`)
			.get(`${endpoint}/42`)
			.reply(200, 'raw changes');

		expect((await execute({ operation }))[0][0].json).toEqual({ [format]: 'raw changes' });
	});

	it('skips caching oversized responses without evicting smaller cached entries', async () => {
		const oversizedPullRequest = {
			...pullRequest,
			number: 43,
			body: 'x'.repeat(PULL_REQUEST_CACHE_MAX_ENTRY_BYTES + 1024),
		};
		nock(server).get(`${endpoint}/42`).reply(200, pullRequest, { ETag: etag });
		await execute({ pullRequestNumber: 42 });

		nock(server)
			.get(`${endpoint}/43`)
			.reply(200, oversizedPullRequest, { ETag: 'W/"oversized-v1"' });
		expect((await execute({ pullRequestNumber: 43 }))[0][0].json).toEqual(oversizedPullRequest);

		nock(server, { badheaders: ['if-none-match'] })
			.get(`${endpoint}/43`)
			.reply(200, oversizedPullRequest, { ETag: 'W/"oversized-v1"' });
		expect((await execute({ pullRequestNumber: 43 }))[0][0].json).toEqual(oversizedPullRequest);

		nock(server).matchHeader('if-none-match', etag).get(`${endpoint}/42`).reply(304);
		expect((await execute({ pullRequestNumber: 42 }))[0][0].json).toEqual(pullRequest);
	});
});
