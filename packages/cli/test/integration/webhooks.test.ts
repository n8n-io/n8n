import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { agent as testAgent } from 'supertest';
import type SuperAgentTest from 'supertest/lib/agent';
import { mock } from 'vitest-mock-extended';

import { ExternalHooks } from '@/external-hooks';
import { LiveWebhooks } from '@/webhooks/live-webhooks';
import { TestWebhooks } from '@/webhooks/test-webhooks';
import { WaitingForms } from '@/webhooks/waiting-forms';
import { WaitingWebhooks } from '@/webhooks/waiting-webhooks';
import { WebhookServer } from '@/webhooks/webhook-server';
import type { IWebhookResponseCallbackData } from '@/webhooks/webhook.types';

let agent: SuperAgentTest;

describe('WebhookServer', () => {
	const liveWebhooks = mockInstance(LiveWebhooks);
	const testWebhooks = mockInstance(TestWebhooks);
	const waitingWebhooks = mockInstance(WaitingWebhooks);
	const waitingForms = mockInstance(WaitingForms);
	mockInstance(ExternalHooks);
	const globalConfig = Container.get(GlobalConfig);

	const mockResponse = (data = {}, headers = {}, status = 200) => {
		const response = mock<IWebhookResponseCallbackData>();
		response.responseCode = status;
		response.data = data;
		response.headers = headers;
		return response;
	};

	beforeAll(async () => {
		const server = new WebhookServer();
		// @ts-expect-error: testWebhooksEnabled is private
		server.testWebhooksEnabled = true;
		await server.start();
		agent = testAgent(server.app);
	});

	describe('CORS', () => {
		const corsOrigins = ['https://example.com', 'null'];
		const tests = [
			['webhook', liveWebhooks],
			['webhookTest', testWebhooks],
			['webhookWaiting', waitingWebhooks],
			['formWaiting', waitingForms],
		] as const;

		for (const [key, manager] of tests) {
			describe(`for ${key}`, () => {
				const pathPrefix = globalConfig.endpoints[key];

				for (const origin of corsOrigins) {
					it(`should allow all origins on preflight requests from ${origin}`, async () => {
						manager.getWebhookMethods.mockResolvedValueOnce(['GET']);

						const response = await agent
							.options(`/${pathPrefix}/abcd`)
							.set('origin', origin)
							.set('access-control-request-method', 'GET');
						expect(response.statusCode).toEqual(204);
						expect(response.body).toEqual({});
						expect(response.headers['access-control-allow-origin']).toEqual('*');
						expect(response.headers['access-control-allow-methods']).toEqual('OPTIONS, GET');
						expect(response.headers.vary ?? '').not.toContain('Origin');
					});

					it(`should allow all origins on regular requests from ${origin}`, async () => {
						manager.executeWebhook.mockResolvedValueOnce(
							mockResponse({ test: true }, { key: 'value ' }),
						);

						const response = await agent
							.get(`/${pathPrefix}/abcd`)
							.set('origin', origin)
							.set('access-control-request-method', 'GET');
						expect(response.statusCode).toEqual(200);
						expect(response.body).toEqual({ test: true });
						expect(response.headers['access-control-allow-origin']).toEqual('*');
						expect(response.headers.key).toEqual('value');
					});
				}
			});
		}

		describe('for webhook with a list of allowed origins', () => {
			const pathPrefix = globalConfig.endpoints.webhook;

			it.each([
				['https://b.com', 'https://b.com'],
				['null', 'https://a.com'],
			])('should return the matching list entry for %s', async (origin, expectedOrigin) => {
				liveWebhooks.findAccessControlOptions.mockResolvedValueOnce({
					allowedOrigins: 'https://a.com, https://b.com',
				});
				liveWebhooks.executeWebhook.mockResolvedValueOnce(mockResponse({ test: true }));

				const response = await agent.get(`/${pathPrefix}/abcd`).set('origin', origin);
				expect(response.statusCode).toEqual(200);
				expect(response.headers['access-control-allow-origin']).toEqual(expectedOrigin);
				expect(response.headers.vary).toContain('Origin');
			});
		});
	});

	describe('Routing for Waiting Webhooks', () => {
		const pathPrefix = globalConfig.endpoints.webhookWaiting;

		waitingWebhooks.executeWebhook.mockImplementation(async (req) => {
			return {
				noWebhookResponse: false,
				responseCode: 200,
				data: {
					params: req.params,
				},
			};
		});

		it('should handle URLs without suffix', async () => {
			const response = await agent.get(`/${pathPrefix}/12345`);

			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				params: { path: '12345' },
			});
		});

		it('should handle URLs with suffix', async () => {
			const response = await agent.get(`/${pathPrefix}/12345/suffix`);

			expect(response.statusCode).toEqual(200);
			expect(response.body).toEqual({
				params: { path: '12345', suffix: 'suffix' },
			});
		});
	});
});
