import { createHmac } from 'crypto';

import { mock } from 'vitest-mock-extended';
import type { IDataObject, IHookFunctions, IWebhookFunctions } from 'n8n-workflow';
import type { MockInstance, Mocked } from 'vitest';

import * as GenericFunctions from '../GenericFunctions';
import { LinearTrigger } from '../LinearTrigger.node';

describe('LinearTrigger', () => {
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
			request.mockResolvedValue({
				data: {
					webhooks: {
						nodes: [
							{ id: 'wh-2', url: webhookUrl, enabled: true, secret: 'old', team: { id: 'team-1' } },
						],
					},
				},
			});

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
