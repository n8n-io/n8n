import { CredentialsHelper } from '@nodes-testing/credentials-helper';
import { NodeTestHarness } from '@nodes-testing/node-test-harness';
import type { IDataObject, IHttpRequestMethods, INodeParameters } from 'n8n-workflow';
import nock from 'nock';
import type { MockInstance } from 'vitest';

const baseUrl = 'https://mybusiness.googleapis.com';
const tokenUrl = 'https://oauth2.googleapis.com';
const account = 'accounts/104578213969250394851';
const location = 'locations/7183021945602238911';
const reviewPath = `/v4/${account}/${location}/reviews/AbFvOqk3Lm9`;
const postName = `${account}/${location}/localPosts/3`;

const expiredTokenData = {
	token_type: 'Bearer',
	expires_in: 3599,
	access_token: 'ACCESSTOKEN',
	refresh_token: 'REFRESHTOKEN',
};

const credentials = {
	googleBusinessProfileOAuth2Api: {
		grantType: 'authorizationCode',
		authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
		accessTokenUrl: `${tokenUrl}/token`,
		clientId: 'CLIENT_ID',
		clientSecret: 'CLIENT_SECRET',
		scope: 'https://www.googleapis.com/auth/business.manage',
		authentication: 'body',
		oauthTokenData: { ...expiredTokenData },
	},
};

const accountAndLocation = {
	account: { __rl: true, value: account, mode: 'name' },
	location: { __rl: true, value: location, mode: 'name' },
};
const review = { __rl: true, value: 'AbFvOqk3Lm9', mode: 'id' };
const post = { __rl: true, value: postName, mode: 'name' };

const cases: Array<{
	description: string;
	parameters: INodeParameters;
	method: IHttpRequestMethods;
	path: string;
	query?: Record<string, string>;
	response: IDataObject;
}> = [
	{
		description: 'review get',
		parameters: { resource: 'review', operation: 'get', ...accountAndLocation, review },
		method: 'GET',
		path: reviewPath,
		response: { reviewId: 'AbFvOqk3Lm9' },
	},
	{
		description: 'review reply',
		parameters: {
			resource: 'review',
			operation: 'reply',
			...accountAndLocation,
			review,
			reply: 'Thank you',
		},
		method: 'PUT',
		path: `${reviewPath}/reply`,
		response: { comment: 'Thank you' },
	},
	{
		description: 'review delete reply',
		parameters: { resource: 'review', operation: 'delete', ...accountAndLocation, review },
		method: 'DELETE',
		path: `${reviewPath}/reply`,
		response: { success: true },
	},
	{
		description: 'post get',
		parameters: { resource: 'post', operation: 'get', ...accountAndLocation, post },
		method: 'GET',
		path: `/v4/${postName}`,
		response: { name: postName },
	},
	{
		description: 'post update',
		parameters: {
			resource: 'post',
			operation: 'update',
			...accountAndLocation,
			post,
			additionalOptions: { summary: 'Updated summary' },
		},
		method: 'PATCH',
		path: `/v4/${postName}`,
		query: { updateMask: 'summary' },
		response: { name: postName, summary: 'Updated summary' },
	},
	{
		description: 'post delete',
		parameters: { resource: 'post', operation: 'delete', ...accountAndLocation, post },
		method: 'DELETE',
		path: `/v4/${postName}`,
		response: { success: true },
	},
];

describe('Google Business Profile - expired token refresh', () => {
	const testHarness = new NodeTestHarness();
	let updateCredentialsSpy: MockInstance;

	afterEach(() => {
		nock.cleanAll();
	});

	afterAll(() => {
		vi.restoreAllMocks();
	});

	for (const { description, parameters, method, path, query = {}, response } of cases) {
		describe(description, () => {
			beforeEach(() => {
				// A refresh writes the new token into the shared credentials object
				credentials.googleBusinessProfileOAuth2Api.oauthTokenData = { ...expiredTokenData };

				vi.spyOn(CredentialsHelper.prototype, 'getParentTypes').mockReturnValue([
					'googleOAuth2Api',
					'oAuth2Api',
				]);
				updateCredentialsSpy = vi
					.spyOn(CredentialsHelper.prototype, 'updateCredentialsOauthTokenData')
					.mockResolvedValue();

				nock(baseUrl)
					.intercept(path, method)
					.query(query)
					.matchHeader('Authorization', 'Bearer ACCESSTOKEN')
					.reply(401, {
						error: {
							code: 401,
							message: 'Request had invalid authentication credentials.',
							status: 'UNAUTHENTICATED',
						},
					});

				nock(tokenUrl).post('/token').reply(200, {
					token_type: 'Bearer',
					expires_in: 3599,
					access_token: 'NEWACCESSTOKEN',
					scope: 'https://www.googleapis.com/auth/business.manage',
				});

				nock(baseUrl)
					.intercept(path, method)
					.query(query)
					.matchHeader('Authorization', 'Bearer NEWACCESSTOKEN')
					.reply(200, response);
			});

			testHarness.setupTest(
				{
					description: `should refresh an expired token and retry the ${description} request`,
					input: {
						workflowData: {
							nodes: [
								{
									parameters: {},
									type: 'n8n-nodes-base.manualTrigger',
									typeVersion: 1,
									position: [0, 0],
									id: '5c2d9e1a-7b3f-4a68-9d0e-1a2b3c4d5e11',
									name: 'Manual Trigger',
								},
								{
									parameters,
									type: 'n8n-nodes-base.googleBusinessProfile',
									typeVersion: 1,
									position: [220, 0],
									id: '5c2d9e1a-7b3f-4a68-9d0e-1a2b3c4d5e12',
									name: 'Google Business Profile',
									credentials: {
										googleBusinessProfileOAuth2Api: {
											id: 'gbp-cred-1',
											name: 'Google Business Profile account',
										},
									},
								},
							],
							connections: {
								'Manual Trigger': {
									main: [[{ node: 'Google Business Profile', type: 'main', index: 0 }]],
								},
							},
						},
					},
					output: {
						nodeData: {
							'Google Business Profile': [[{ json: response }]],
						},
					},
				},
				{
					credentials,
					customAssertions: () => {
						expect(updateCredentialsSpy).toHaveBeenCalledTimes(1);
						expect(updateCredentialsSpy.mock.calls[0][2]).toMatchObject({
							oauthTokenData: expect.objectContaining({ access_token: 'NEWACCESSTOKEN' }),
						});
						expect(nock.isDone()).toBe(true);
					},
				},
			);
		});
	}
});
