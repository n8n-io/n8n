import { createHmac } from 'crypto';

import { mock } from 'vitest-mock-extended';
import type {
	IDataObject,
	IHookFunctions,
	ILoadOptionsFunctions,
	IWebhookFunctions,
} from 'n8n-workflow';
import type { MockInstance, Mocked } from 'vitest';

import * as GenericFunctions from '../GenericFunctions';
import { LinearTrigger } from '../LinearTrigger.node';

const WEBHOOK_URL = 'https://n8n.example.com/webhook/abc';

function page(property: string, nodes: IDataObject[], hasNextPage: boolean, endCursor: string) {
	return { data: { [property]: { nodes, pageInfo: { hasNextPage, endCursor } } } };
}

function teams(from: number, count: number) {
	return Array.from({ length: count }, (_, i) => ({
		id: `team-${from + i}`,
		name: `Team ${from + i}`,
	}));
}

describe('LinearTrigger', () => {
	const node = new LinearTrigger();
	const httpRequestWithAuthentication = vi.fn();

	beforeEach(() => {
		httpRequestWithAuthentication.mockReset();
	});

	describe('getTeams', () => {
		it('should return teams from every page', async () => {
			// The pagination helper reuses one body object, so copy the variables of each request
			const requestVariables: IDataObject[] = [];
			const pages = [
				page('teams', teams(1, 50), true, 'cursor-1'),
				page('teams', teams(51, 5), false, 'cursor-2'),
			];
			httpRequestWithAuthentication.mockImplementation(
				async (_credential: string, options: { body: { variables: IDataObject } }) => {
					requestVariables.push({ ...options.body.variables });
					return pages.shift();
				},
			);

			const context = {
				getNodeParameter: vi.fn().mockReturnValue('apiToken'),
				getNode: vi.fn().mockReturnValue({}),
				helpers: { httpRequestWithAuthentication },
			} as unknown as ILoadOptionsFunctions;

			const result = await node.methods.loadOptions.getTeams.call(context);

			expect(result).toHaveLength(55);
			expect(result[54]).toEqual({ name: 'Team 55', value: 'team-55' });
			expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(2);
			expect(requestVariables).toEqual([
				{ first: 50, after: null },
				{ first: 50, after: 'cursor-1' },
			]);
		});
	});

	describe('checkExists', () => {
		const staticData: IDataObject = {};
		const context = {
			getNodeWebhookUrl: vi.fn().mockReturnValue(WEBHOOK_URL),
			getWorkflowStaticData: vi.fn().mockReturnValue(staticData),
			getNodeParameter: vi.fn((name: string) => (name === 'teamId' ? 'team-60' : 'apiToken')),
			getNode: vi.fn().mockReturnValue({}),
			helpers: { httpRequestWithAuthentication },
		} as unknown as IHookFunctions;

		beforeEach(() => {
			delete staticData.webhookId;
		});

		function teamWebhooksPage(nodes: IDataObject[], hasNextPage: boolean, endCursor: string) {
			return { data: { team: { webhooks: { nodes, pageInfo: { hasNextPage, endCursor } } } } };
		}

		it('should query only the webhooks of the selected team', async () => {
			httpRequestWithAuthentication.mockResolvedValueOnce(teamWebhooksPage([], false, ''));

			await node.webhookMethods.default.checkExists.call(context);

			const { body } = httpRequestWithAuthentication.mock.calls[0][1];
			expect(body.query).toContain('team (id: $teamId)');
			expect(body.variables.teamId).toBe('team-60');
		});

		it('should find a matching webhook after the first page', async () => {
			const firstPage = Array.from({ length: 50 }, (_, i) => ({
				id: `webhook-${i}`,
				url: 'https://other.example.com',
				enabled: true,
			}));
			httpRequestWithAuthentication
				.mockResolvedValueOnce(teamWebhooksPage(firstPage, true, 'cursor-1'))
				.mockResolvedValueOnce(
					teamWebhooksPage(
						[{ id: 'webhook-match', url: WEBHOOK_URL, enabled: true }],
						false,
						'cursor-2',
					),
				);

			const exists = await node.webhookMethods.default.checkExists.call(context);

			expect(exists).toBe(true);
			expect(staticData.webhookId).toBe('webhook-match');
		});

		it('should skip disabled webhooks', async () => {
			httpRequestWithAuthentication.mockResolvedValueOnce(
				teamWebhooksPage([{ id: 'webhook-disabled', url: WEBHOOK_URL, enabled: false }], false, ''),
			);

			const exists = await node.webhookMethods.default.checkExists.call(context);

			expect(exists).toBe(false);
			expect(staticData.webhookId).toBeUndefined();
		});
	});
});

describe('LinearTrigger signing secret', () => {
	const secret = 'test-signing-secret';
	const body = {
		action: 'create',
		type: 'Issue',
		data: { id: 'issue-1' },
		webhookTimestamp: Date.now(),
	};
	const rawBody = Buffer.from(JSON.stringify(body));

	let node: LinearTrigger;
	let webhookFunctions: Mocked<IWebhookFunctions>;
	let response: { status: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> };

	const signWith = (signingSecret: string) =>
		createHmac('sha256', signingSecret).update(rawBody).digest('hex');

	beforeEach(() => {
		node = new LinearTrigger();
		webhookFunctions = mock<IWebhookFunctions>();
		response = {
			status: vi.fn().mockReturnThis(),
			send: vi.fn().mockReturnValue({ end: vi.fn() }),
		};

		webhookFunctions.getWorkflowStaticData.mockReturnValue({ webhookSecret: secret });
		webhookFunctions.getNodeParameter.mockReturnValue('apiToken');
		webhookFunctions.getCredentials.mockResolvedValue({});
		webhookFunctions.getBodyData.mockReturnValue(body);
		webhookFunctions.getResponseObject.mockReturnValue(response as never);
		webhookFunctions.helpers = {
			returnJsonArray: vi.fn((data: unknown) => [data]),
		} as never;
	});

	const mockRequest = (signature?: string) =>
		webhookFunctions.getRequestObject.mockReturnValue({
			rawBody,
			header: (name: string) => (name === 'linear-signature' ? signature : undefined),
		} as never);

	it('should return workflow data when the signature matches the stored webhook secret', async () => {
		mockRequest(signWith(secret));

		const result = await node.webhook.call(webhookFunctions);

		expect(result.workflowData).toEqual([[body]]);
	});

	it('should respond 401 when the signature is invalid', async () => {
		mockRequest(signWith('wrong-secret'));

		const result = await node.webhook.call(webhookFunctions);

		expect(response.status).toHaveBeenCalledWith(401);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('should respond 401 when the signature header is missing', async () => {
		mockRequest(undefined);

		const result = await node.webhook.call(webhookFunctions);

		expect(response.status).toHaveBeenCalledWith(401);
		expect(result).toEqual({ noWebhookResponse: true });
	});

	it('should fall back to the credential signing secret when no secret is stored', async () => {
		webhookFunctions.getWorkflowStaticData.mockReturnValue({});
		webhookFunctions.getCredentials.mockResolvedValue({ signingSecret: 'credential-secret' });
		mockRequest(signWith('credential-secret'));

		const result = await node.webhook.call(webhookFunctions);

		expect(result.workflowData).toEqual([[body]]);
	});

	it('should use the stored webhook secret instead of the credential signing secret', async () => {
		webhookFunctions.getCredentials.mockResolvedValue({ signingSecret: 'credential-secret' });

		mockRequest(signWith(secret));
		expect((await node.webhook.call(webhookFunctions)).workflowData).toEqual([[body]]);

		mockRequest(signWith('credential-secret'));
		expect(await node.webhook.call(webhookFunctions)).toEqual({ noWebhookResponse: true });
	});

	describe('webhookMethods', () => {
		const webhookUrl = 'https://n8n.example.com/webhook/linear';
		let hookFunctions: Mocked<IHookFunctions>;
		let staticData: IDataObject;
		let request: MockInstance<typeof GenericFunctions.linearApiRequest>;

		beforeEach(() => {
			staticData = {};
			hookFunctions = mock<IHookFunctions>();
			hookFunctions.getWorkflowStaticData.mockReturnValue(staticData);
			hookFunctions.getNodeWebhookUrl.mockReturnValue(webhookUrl);
			hookFunctions.getNodeParameter.mockImplementation(
				(name: string) => ({ teamId: 'team-1', resources: ['issue'] })[name] as never,
			);
			request = vi.spyOn(GenericFunctions, 'linearApiRequest');
		});

		afterEach(() => vi.restoreAllMocks());

		it('create: stores the webhook ID and signing secret', async () => {
			request.mockResolvedValue({
				data: { webhookCreate: { success: true, webhook: { id: 'wh-1', secret: 'new-secret' } } },
			});

			expect(await node.webhookMethods.default.create.call(hookFunctions)).toBe(true);
			expect(staticData).toEqual({ webhookId: 'wh-1', webhookSecret: 'new-secret' });
		});

		it('checkExists: stores the signing secret of an existing webhook', async () => {
			vi.spyOn(GenericFunctions, 'linearApiRequestAllItems').mockResolvedValue([
				{ id: 'wh-2', url: webhookUrl, enabled: true, secret: 'old' },
			]);

			expect(await node.webhookMethods.default.checkExists.call(hookFunctions)).toBe(true);
			expect(staticData).toEqual({ webhookId: 'wh-2', webhookSecret: 'old' });
		});

		it('delete: clears the webhook ID and signing secret', async () => {
			Object.assign(staticData, { webhookId: 'wh-1', webhookSecret: 'new-secret' });
			request.mockResolvedValue({ data: { webhookDelete: { success: true } } });

			expect(await node.webhookMethods.default.delete.call(hookFunctions)).toBe(true);
			expect(staticData).toEqual({});
		});
	});
});
