import crypto from 'crypto';
import type * as express from 'express';
import { mock, mockDeep } from 'vitest-mock-extended';
import type { IDataObject, IHookFunctions, INode, IWebhookFunctions } from 'n8n-workflow';
import * as GenericFunctions from '../GenericFunctions';
import type { WhatsAppAppWebhookSubscription, WhatsAppPageEvent } from '../types';
import { WhatsAppTrigger, filterStatuses } from '../WhatsAppTrigger.node';
import type { Mock, Mocked, MockInstance } from 'vitest';

// The node is loaded through vite here, so vi.mock intercepts its `createHmac` import.
// Expose the same mock as both the named export (used by the node) and on default (used
// by this test's `import crypto from 'crypto'`).
vi.mock('crypto', () => {
	const createHmac = vi.fn();
	return { createHmac, default: { createHmac } };
});

describe('WhatsAppTrigger', () => {
	let node: WhatsAppTrigger;
	let mockHookFunctions: Mocked<IHookFunctions>;
	let mockWebhookFunctions: Mocked<IWebhookFunctions>;
	let mockNode: Mocked<INode>;

	let appWebhookSubscriptionListSpy: MockInstance;
	let appWebhookSubscriptionCreateSpy: MockInstance;
	let appWebhookSubscriptionDeleteSpy: MockInstance;

	beforeEach(() => {
		appWebhookSubscriptionListSpy = vi.spyOn(GenericFunctions, 'appWebhookSubscriptionList');
		appWebhookSubscriptionCreateSpy = vi.spyOn(GenericFunctions, 'appWebhookSubscriptionCreate');
		appWebhookSubscriptionDeleteSpy = vi.spyOn(GenericFunctions, 'appWebhookSubscriptionDelete');

		node = new WhatsAppTrigger();
		mockHookFunctions = mockDeep<IHookFunctions>();
		mockWebhookFunctions = mockDeep<IWebhookFunctions>();
		mockNode = mock<INode>({
			id: 'test-node-id',
			name: 'WhatsApp Trigger',
			type: 'n8n-nodes-base.whatsAppTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		});

		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.resetAllMocks();
	});

	describe('filterStatuses', () => {
		const mockEvents = [
			{ statuses: [{ status: 'sent' }] },
			{ statuses: [{ status: 'delivered' }] },
			{ statuses: [{ status: 'read' }] },
			{ statuses: [{ status: 'failed' }] },
			{},
		];

		it('should return all events when allowedStatuses is undefined', () => {
			const result = filterStatuses(mockEvents, undefined);
			expect(result).toEqual(mockEvents);
		});

		it('should return all events when allowedStatuses includes "all"', () => {
			const result = filterStatuses(mockEvents, ['all']);
			expect(result).toEqual(mockEvents);
		});

		it('should filter events with no statuses when allowedStatuses is empty', () => {
			const result = filterStatuses(mockEvents, []);
			expect(result).toEqual([{}]);
		});

		it('should filter events by specific statuses', () => {
			const result = filterStatuses(mockEvents, ['sent', 'delivered']);
			expect(result).toEqual([
				{ statuses: [{ status: 'sent' }] },
				{ statuses: [{ status: 'delivered' }] },
				{},
			]);
		});

		it('should handle events with multiple statuses', () => {
			const eventsWithMultipleStatuses = [
				{ statuses: [{ status: 'sent' }, { status: 'delivered' }] },
				{ statuses: [{ status: 'read' }] },
			];
			const result = filterStatuses(eventsWithMultipleStatuses, ['sent']);
			expect(result).toEqual([{ statuses: [{ status: 'sent' }, { status: 'delivered' }] }]);
		});
	});

	describe('Webhook Methods', () => {
		describe('checkExists', () => {
			beforeEach(() => {
				mockHookFunctions.getNodeWebhookUrl.mockReturnValue('https://test.com/webhook');
				mockHookFunctions.getCredentials.mockResolvedValue({
					clientId: 'test-app-id',
					clientSecret: 'test-secret',
				});
				mockHookFunctions.getNodeParameter.mockImplementation((paramName: string) => {
					if (paramName === 'updates') {
						return ['messages', 'account_update'] as string[];
					}
					return undefined;
				});
				mockHookFunctions.getNode.mockReturnValue(mockNode);
			});

			it('should return false when no subscription exists', async () => {
				appWebhookSubscriptionListSpy.mockResolvedValue([]);

				const result = await node.webhookMethods.default.checkExists.call(mockHookFunctions);

				expect(result).toBe(false);
				expect(appWebhookSubscriptionListSpy).toHaveBeenCalledWith('test-app-id');
			});

			it('should return true when matching subscription exists', async () => {
				const mockSubscription: WhatsAppAppWebhookSubscription = {
					object: 'whatsapp_business_account',
					callback_url: 'https://test.com/webhook',
					active: true,
					fields: [
						{ name: 'account_update', version: '1.0' },
						{ name: 'messages', version: '1.0' },
					],
				};

				appWebhookSubscriptionListSpy.mockResolvedValue([mockSubscription]);

				const result = await node.webhookMethods.default.checkExists.call(mockHookFunctions);

				expect(result).toBe(true);
			});

			describe('when another callback URL holds the subscription', () => {
				const subscriptionFor = (callbackUrl: string): WhatsAppAppWebhookSubscription => ({
					object: 'whatsapp_business_account',
					callback_url: callbackUrl,
					active: true,
					fields: [
						{ name: 'account_update', version: '1.0' },
						{ name: 'messages', version: '1.0' },
					],
				});

				beforeEach(() => {
					mockHookFunctions.getNode.mockReturnValue({ ...mockNode, webhookId: 'own-webhook-id' });
					mockHookFunctions.getNodeWebhookUrl.mockReturnValue(
						'https://n8n.example.com/webhook-test/own-webhook-id/webhook',
					);
					mockHookFunctions.getRestApiUrl.mockReturnValue('https://n8n.example.com/rest');
					mockHookFunctions.getMode.mockReturnValue('manual');
				});

				it('should tell the user to unpublish when the editor test is blocked by its own production URL', async () => {
					appWebhookSubscriptionListSpy.mockResolvedValue([
						subscriptionFor('https://n8n.example.com/webhook/own-webhook-id/webhook'),
					]);

					await expect(
						node.webhookMethods.default.checkExists.call(mockHookFunctions),
					).rejects.toMatchObject({
						message:
							'This workflow is published, so WhatsApp sends events to its production URL. Unpublish the workflow to test this trigger in the editor, then publish it again.',
						level: 'warning',
					});
					expect(appWebhookSubscriptionDeleteSpy).not.toHaveBeenCalled();
				});

				it('should still find its own production URL when the REST API URL is empty', async () => {
					mockHookFunctions.getRestApiUrl.mockReturnValue('');
					appWebhookSubscriptionListSpy.mockResolvedValue([
						subscriptionFor('https://n8n.example.com/webhook/own-webhook-id/webhook'),
					]);

					await expect(
						node.webhookMethods.default.checkExists.call(mockHookFunctions),
					).rejects.toThrow('This workflow is published');
				});

				it('should tell the user to unpublish when production webhooks use another origin than the editor', async () => {
					mockHookFunctions.getRestApiUrl.mockReturnValue('https://hooks.example.com/rest');
					appWebhookSubscriptionListSpy.mockResolvedValue([
						subscriptionFor('https://hooks.example.com/webhook/own-webhook-id/webhook'),
					]);

					await expect(
						node.webhookMethods.default.checkExists.call(mockHookFunctions),
					).rejects.toThrow(
						'This workflow is published, so WhatsApp sends events to its production URL. Unpublish the workflow to test this trigger in the editor, then publish it again.',
					);
				});

				it.each([
					{
						case: 'belongs to another webhook',
						url: 'https://n8n.example.com/webhook/other-webhook-id/webhook',
					},
					{ case: 'is not a valid URL', url: 'not a url /own-webhook-id/webhook' },
					{
						case: 'is the same workflow on another n8n instance',
						url: 'https://other-n8n.example.com/webhook/own-webhook-id/webhook',
					},
				])('should throw the generic error when the URL $case', async ({ url }) => {
					appWebhookSubscriptionListSpy.mockResolvedValue([subscriptionFor(url)]);

					await expect(
						node.webhookMethods.default.checkExists.call(mockHookFunctions),
					).rejects.toMatchObject({
						message:
							'The Meta app test-app-id already sends WhatsApp events to another URL, for example a trigger in another workflow. Meta allows one WhatsApp trigger for each app. Use a different Meta app for this trigger.',
						level: 'warning',
					});
					expect(appWebhookSubscriptionDeleteSpy).not.toHaveBeenCalled();
				});

				it('should throw the generic error when a published workflow finds its own test URL', async () => {
					mockHookFunctions.getMode.mockReturnValue('trigger');
					mockHookFunctions.getNodeWebhookUrl.mockReturnValue(
						'https://n8n.example.com/webhook/own-webhook-id/webhook',
					);
					appWebhookSubscriptionListSpy.mockResolvedValue([
						subscriptionFor('https://n8n.example.com/webhook-test/own-webhook-id/webhook'),
					]);

					await expect(
						node.webhookMethods.default.checkExists.call(mockHookFunctions),
					).rejects.toThrow(
						'The Meta app test-app-id already sends WhatsApp events to another URL',
					);
				});
			});

			it('should return false when subscription fields do not match subscribed events', async () => {
				const mockSubscription: WhatsAppAppWebhookSubscription = {
					object: 'whatsapp_business_account',
					callback_url: 'https://test.com/webhook',
					active: true,
					fields: [{ name: 'different_field', version: '1.0' }],
				};

				appWebhookSubscriptionListSpy.mockResolvedValue([mockSubscription]);

				const result = await node.webhookMethods.default.checkExists.call(mockHookFunctions);

				expect(result).toBe(false);
				expect(appWebhookSubscriptionDeleteSpy).not.toHaveBeenCalled();
			});
		});

		describe('create', () => {
			beforeEach(() => {
				mockHookFunctions.getNodeWebhookUrl.mockReturnValue('https://test.com/webhook');
				mockHookFunctions.getCredentials.mockResolvedValue({
					clientId: 'test-app-id',
					clientSecret: 'test-secret',
				});
				mockHookFunctions.getNodeParameter.mockReturnValue(['messages', 'account_update']);
				mockHookFunctions.getNode.mockReturnValue(mockNode);
			});

			it('should create webhook subscription successfully', async () => {
				appWebhookSubscriptionCreateSpy.mockResolvedValue({ success: true });

				const result = await node.webhookMethods.default.create.call(mockHookFunctions);

				expect(result).toBe(true);
				expect(appWebhookSubscriptionCreateSpy).toHaveBeenCalledWith('test-app-id', {
					object: 'whatsapp_business_account',
					callback_url: 'https://test.com/webhook',
					verify_token: 'test-node-id',
					fields: JSON.stringify(['messages', 'account_update']),
					include_values: true,
				});
			});
		});

		describe('delete', () => {
			const ownSubscription: WhatsAppAppWebhookSubscription = {
				object: 'whatsapp_business_account',
				callback_url: 'https://test.com/webhook',
				active: true,
				fields: [{ name: 'messages', version: '1.0' }],
			};

			beforeEach(() => {
				mockHookFunctions.getNodeWebhookUrl.mockReturnValue('https://test.com/webhook');
				mockHookFunctions.getCredentials.mockResolvedValue({
					clientId: 'test-app-id',
					clientSecret: 'test-secret',
				});
				appWebhookSubscriptionDeleteSpy.mockResolvedValue({ success: true });
			});

			it('should delete the subscription when its callback URL is the node webhook URL', async () => {
				appWebhookSubscriptionListSpy.mockResolvedValue([ownSubscription]);

				const result = await node.webhookMethods.default.delete.call(mockHookFunctions);

				expect(result).toBe(true);
				expect(appWebhookSubscriptionListSpy).toHaveBeenCalledWith('test-app-id');
				expect(appWebhookSubscriptionDeleteSpy).toHaveBeenCalledWith(
					'test-app-id',
					'whatsapp_business_account',
				);
			});

			it('should delete an inactive subscription when its callback URL is the node webhook URL', async () => {
				appWebhookSubscriptionListSpy.mockResolvedValue([{ ...ownSubscription, active: false }]);

				await node.webhookMethods.default.delete.call(mockHookFunctions);

				expect(appWebhookSubscriptionDeleteSpy).toHaveBeenCalledTimes(1);
			});

			it.each([
				['another service', 'https://inbox.example.com/webhooks/whatsapp'],
				['the same path on another host', 'https://staging.test.com/webhook'],
			])(
				'should keep the subscription when its callback URL points to %s',
				async (_, callbackUrl) => {
					appWebhookSubscriptionListSpy.mockResolvedValue([
						{ ...ownSubscription, callback_url: callbackUrl },
					]);

					const result = await node.webhookMethods.default.delete.call(mockHookFunctions);

					expect(result).toBe(true);
					expect(appWebhookSubscriptionDeleteSpy).not.toHaveBeenCalled();
				},
			);

			it.each([
				['no subscriptions', []],
				['only a subscription for another object', [{ ...ownSubscription, object: 'page' }]],
			])('should not delete anything when the app has %s', async (_, subscriptions) => {
				appWebhookSubscriptionListSpy.mockResolvedValue(subscriptions);

				const result = await node.webhookMethods.default.delete.call(mockHookFunctions);

				expect(result).toBe(true);
				expect(appWebhookSubscriptionDeleteSpy).not.toHaveBeenCalled();
			});

			it('should not delete the subscription when listing subscriptions fails', async () => {
				appWebhookSubscriptionListSpy.mockRejectedValue(new Error('API Error'));

				await expect(node.webhookMethods.default.delete.call(mockHookFunctions)).rejects.toThrow(
					'API Error',
				);
				expect(appWebhookSubscriptionDeleteSpy).not.toHaveBeenCalled();
			});
		});
	});

	describe('webhook', () => {
		beforeEach(() => {
			mockWebhookFunctions.getCredentials.mockResolvedValue({
				clientId: 'test-app-id',
				clientSecret: 'test-secret',
			});
			mockWebhookFunctions.getNode.mockReturnValue(mockNode);
			mockWebhookFunctions.getNodeParameter.mockReturnValue({});
			mockWebhookFunctions.getWorkflow.mockReturnValue({ id: 'test-workflow-id', active: false });
		});

		describe('setup webhook (GET)', () => {
			it('should handle challenge verification successfully', async () => {
				const mockRequest = {
					rawBody: Buffer.from('test'),
				};
				const mockResponse = {
					status: vi.fn().mockReturnThis(),
					type: vi.fn().mockReturnThis(),
					send: vi.fn().mockReturnThis(),
					end: vi.fn(),
				} as unknown as express.Response;

				mockWebhookFunctions.getWebhookName.mockReturnValue('setup');
				mockWebhookFunctions.getQueryData.mockReturnValue({
					'hub.challenge': 'test-challenge',
					'hub.verify_token': 'test-node-id',
				} as any);
				mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
				mockWebhookFunctions.getResponseObject.mockReturnValue(mockResponse);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(result).toEqual({ noWebhookResponse: true });
				expect(mockResponse.status).toHaveBeenCalledWith(200);
				expect(mockResponse.type).toHaveBeenCalledWith('text/plain');
				expect(mockResponse.send).toHaveBeenCalledWith('test-challenge');
				expect(mockResponse.end).toHaveBeenCalled();
			});

			it('should return empty object when verify token does not match', async () => {
				mockWebhookFunctions.getWebhookName.mockReturnValue('setup');
				mockWebhookFunctions.getQueryData.mockReturnValue({
					'hub.challenge': 'test-challenge',
					'hub.verify_token': 'wrong-token',
				} as any);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(result).toEqual({});
			});

			it('should return empty object when no challenge is provided', async () => {
				const mockRequest = {
					rawBody: Buffer.from('test'),
				};
				const mockBodyData = {
					object: 'whatsapp_business_account',
					entry: [],
				};

				mockWebhookFunctions.getWebhookName.mockReturnValue('setup');
				mockWebhookFunctions.getQueryData.mockReturnValue({});
				mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
				mockWebhookFunctions.getBodyData.mockReturnValue(mockBodyData as any);
				mockWebhookFunctions.getHeaderData.mockReturnValue({
					'x-hub-signature-256': 'sha256=test-signature',
				} as any);

				const createHmacSpy = vi.mocked(crypto.createHmac);
				const mockHmac = {
					update: vi.fn().mockReturnThis(),
					digest: vi.fn().mockReturnValue('test-signature'),
				};
				createHmacSpy.mockReturnValue(mockHmac as unknown as ReturnType<typeof crypto.createHmac>);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(result).toEqual({});
			});
		});

		describe('default webhook (POST)', () => {
			beforeEach(() => {
				mockWebhookFunctions.getWebhookName.mockReturnValue('default');
			});

			it('should process valid webhook data successfully', async () => {
				const mockRequest = {
					rawBody: Buffer.from('test-body'),
				};
				const mockBodyData: WhatsAppPageEvent = {
					object: 'whatsapp_business_account',
					entry: [
						{
							id: 'entry-1',
							time: 1234567890,
							changes: [
								{
									field: 'messages',
									value: {
										statuses: [{ status: 'sent' }],
									},
								},
							],
						},
					],
				};

				mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
				mockWebhookFunctions.getBodyData.mockReturnValue(mockBodyData as any);
				mockWebhookFunctions.getHeaderData.mockReturnValue({
					'x-hub-signature-256': 'sha256=test-signature',
				} as any);
				mockWebhookFunctions.getNodeParameter.mockReturnValue({});

				// Mock crypto.createHmac to return predictable signature
				const createHmacSpy = vi.mocked(crypto.createHmac);
				const mockHmac = {
					update: vi.fn().mockReturnThis(),
					digest: vi.fn().mockReturnValue('test-signature'),
				};
				createHmacSpy.mockReturnValue(mockHmac as unknown as ReturnType<typeof crypto.createHmac>);

				// Mock helpers.returnJsonArray
				(mockWebhookFunctions.helpers.returnJsonArray as Mock).mockReturnValue([
					{ json: { statuses: [{ status: 'sent' }], field: 'messages' } },
				]);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(mockWebhookFunctions.logger.warn).not.toHaveBeenCalled();
				expect(result.workflowData?.[0]).toHaveLength(1);
				expect(result.workflowData?.[0]?.[0].json).toEqual({
					statuses: [{ status: 'sent' }],
					field: 'messages',
				});
			});

			describe('signature check', () => {
				const mockRequest = { rawBody: Buffer.from('test-body') };

				beforeEach(() => {
					mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
					mockWebhookFunctions.getBodyData.mockReturnValue({
						object: 'whatsapp_business_account',
						entry: [],
					} as any);
					const mockHmac = {
						update: vi.fn().mockReturnThis(),
						digest: vi.fn().mockReturnValue('correct-signature'),
					};
					vi.mocked(crypto.createHmac).mockReturnValue(
						mockHmac as unknown as ReturnType<typeof crypto.createHmac>,
					);
				});

				const expectNoSecretsLogged = () => {
					const logged = JSON.stringify(vi.mocked(mockWebhookFunctions.logger.warn).mock.calls);
					expect(logged).not.toContain('test-secret');
					expect(logged).not.toContain('correct-signature');
					expect(logged).not.toContain('wrong-signature');
					expect(logged).not.toContain('test-body');
				};

				it('should ignore the request and log a warning when the signature does not match', async () => {
					mockWebhookFunctions.getHeaderData.mockReturnValue({
						'x-hub-signature-256': 'sha256=wrong-signature',
					});

					const result = await node.webhook.call(mockWebhookFunctions);

					expect(result).toEqual({});
					expect(mockWebhookFunctions.logger.warn).toHaveBeenCalledTimes(1);
					expect(mockWebhookFunctions.logger.warn).toHaveBeenCalledWith(
						"WhatsApp Trigger ignored a request because its signature doesn't match. Make sure that the events come from the Meta app in the WhatsApp OAuth API credential. If you reset the App Secret in Meta, update the Client Secret in the credential.",
						{ nodeName: 'WhatsApp Trigger', workflowId: 'test-workflow-id' },
					);
					expectNoSecretsLogged();
				});

				it.each([
					{ case: 'missing', headers: {} },
					{ case: 'empty', headers: { 'x-hub-signature-256': '' } },
				])(
					'should ignore the request and log a warning when the signature header is $case',
					async ({ headers }) => {
						mockWebhookFunctions.getHeaderData.mockReturnValue(headers);

						const result = await node.webhook.call(mockWebhookFunctions);

						expect(result).toEqual({});
						expect(mockWebhookFunctions.logger.warn).toHaveBeenCalledTimes(1);
						expect(mockWebhookFunctions.logger.warn).toHaveBeenCalledWith(
							'WhatsApp Trigger ignored a request without an X-Hub-Signature-256 header. Meta signs all webhook events, so this request did not come from Meta, or a proxy removed the header.',
							{ nodeName: 'WhatsApp Trigger', workflowId: 'test-workflow-id' },
						);
						expectNoSecretsLogged();
					},
				);
			});

			it('should return empty object when object is not whatsapp_business_account', async () => {
				const mockRequest = {
					rawBody: Buffer.from('test-body'),
				};
				const mockBodyData = {
					object: 'different_object',
					entry: [],
				};

				mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
				mockWebhookFunctions.getBodyData.mockReturnValue(mockBodyData as any);
				mockWebhookFunctions.getHeaderData.mockReturnValue({
					'x-hub-signature-256': 'sha256=test-signature',
				} as any);

				const createHmacSpy = vi.mocked(crypto.createHmac);
				const mockHmac = {
					update: vi.fn().mockReturnThis(),
					digest: vi.fn().mockReturnValue('test-signature'),
				};
				createHmacSpy.mockReturnValue(mockHmac as unknown as ReturnType<typeof crypto.createHmac>);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(result).toEqual({});
			});

			it('should filter events based on messageStatusUpdates option', async () => {
				const mockRequest = {
					rawBody: Buffer.from('test-body'),
				};
				const mockBodyData: WhatsAppPageEvent = {
					object: 'whatsapp_business_account',
					entry: [
						{
							id: 'entry-1',
							time: 1234567890,
							changes: [
								{
									field: 'messages',
									value: {
										statuses: [{ status: 'sent' }],
									},
								},
								{
									field: 'messages',
									value: {
										statuses: [{ status: 'delivered' }],
									},
								},
								{
									field: 'messages',
									value: {
										statuses: [{ status: 'read' }],
									},
								},
							],
						},
					],
				};

				mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
				mockWebhookFunctions.getBodyData.mockReturnValue(mockBodyData as any);
				mockWebhookFunctions.getHeaderData.mockReturnValue({
					'x-hub-signature-256': 'sha256=test-signature',
				} as any);
				mockWebhookFunctions.getNodeParameter.mockReturnValue({
					messageStatusUpdates: ['sent', 'delivered'],
				});

				const createHmacSpy = vi.mocked(crypto.createHmac);
				const mockHmac = {
					update: vi.fn().mockReturnThis(),
					digest: vi.fn().mockReturnValue('test-signature'),
				};
				createHmacSpy.mockReturnValue(mockHmac as unknown as ReturnType<typeof crypto.createHmac>);

				// Mock helpers.returnJsonArray for filtered results
				(mockWebhookFunctions.helpers.returnJsonArray as Mock).mockReturnValue([
					{ json: { statuses: [{ status: 'sent' }], field: 'messages' } },
					{ json: { statuses: [{ status: 'delivered' }], field: 'messages' } },
				]);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(result.workflowData?.[0]).toHaveLength(2);
				expect((result.workflowData?.[0]?.[0]?.json?.statuses as IDataObject[])?.[0]?.status).toBe(
					'sent',
				);
				expect((result.workflowData?.[0]?.[1]?.json?.statuses as IDataObject[])?.[0]?.status).toBe(
					'delivered',
				);
			});

			it('should return empty object when no events match filters', async () => {
				const mockRequest = {
					rawBody: Buffer.from('test-body'),
				};
				const mockBodyData: WhatsAppPageEvent = {
					object: 'whatsapp_business_account',
					entry: [
						{
							id: 'entry-1',
							time: 1234567890,
							changes: [
								{
									field: 'messages',
									value: {
										statuses: [{ status: 'read' }],
									},
								},
							],
						},
					],
				};

				mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
				mockWebhookFunctions.getBodyData.mockReturnValue(mockBodyData as any);
				mockWebhookFunctions.getHeaderData.mockReturnValue({
					'x-hub-signature-256': 'sha256=test-signature',
				} as any);
				mockWebhookFunctions.getNodeParameter.mockReturnValue({
					messageStatusUpdates: ['sent', 'delivered'],
				});

				const createHmacSpy = vi.mocked(crypto.createHmac);
				const mockHmac = {
					update: vi.fn().mockReturnThis(),
					digest: vi.fn().mockReturnValue('test-signature'),
				};
				createHmacSpy.mockReturnValue(mockHmac as unknown as ReturnType<typeof crypto.createHmac>);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(result).toEqual({});
			});

			it('should handle events without statuses when filtering', async () => {
				const mockRequest = {
					rawBody: Buffer.from('test-body'),
				};
				const mockBodyData: WhatsAppPageEvent = {
					object: 'whatsapp_business_account',
					entry: [
						{
							id: 'entry-1',
							time: 1234567890,
							changes: [
								{
									field: 'messages',
									value: {
										// No statuses property
									},
								},
							],
						},
					],
				};

				mockWebhookFunctions.getRequestObject.mockReturnValue(mockRequest as any);
				mockWebhookFunctions.getBodyData.mockReturnValue(mockBodyData as any);
				mockWebhookFunctions.getHeaderData.mockReturnValue({
					'x-hub-signature-256': 'sha256=test-signature',
				} as any);
				mockWebhookFunctions.getNodeParameter.mockReturnValue({
					messageStatusUpdates: ['sent'],
				});

				const createHmacSpy = vi.mocked(crypto.createHmac);
				const mockHmac = {
					update: vi.fn().mockReturnThis(),
					digest: vi.fn().mockReturnValue('test-signature'),
				};
				createHmacSpy.mockReturnValue(mockHmac as unknown as ReturnType<typeof crypto.createHmac>);

				// Mock helpers.returnJsonArray for events without statuses
				(mockWebhookFunctions.helpers.returnJsonArray as Mock).mockReturnValue([
					{ json: { field: 'messages' } },
				]);

				const result = await node.webhook.call(mockWebhookFunctions);

				expect(result.workflowData?.[0]).toHaveLength(1);
				expect(result.workflowData?.[0]?.[0].json).toEqual({
					field: 'messages',
				});
			});
		});
	});

	describe('Error Handling', () => {
		it('should handle API errors in webhook methods', async () => {
			mockHookFunctions.getCredentials.mockResolvedValue({
				clientId: 'test-app-id',
				clientSecret: 'test-secret',
			});
			mockHookFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'updates') {
					return ['messages', 'account_update'];
				}
				return undefined;
			});
			appWebhookSubscriptionListSpy.mockRejectedValue(new Error('API Error'));

			await expect(node.webhookMethods.default.checkExists.call(mockHookFunctions)).rejects.toThrow(
				'API Error',
			);
		});
	});
});
