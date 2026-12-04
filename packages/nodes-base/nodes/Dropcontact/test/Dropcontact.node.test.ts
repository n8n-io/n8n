import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions, IWebhookFunctions } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import type * as _importType0 from 'n8n-workflow';

import { Dropcontact } from '../Dropcontact.node';
import { dropcontactApiRequest } from '../GenericFunction';
import type * as _importType1 from '../GenericFunction';

vi.mock('n8n-workflow', async () => ({
	...(await vi.importActual<typeof _importType0>('n8n-workflow')),
	sleepUnlessExecutionCancelled: vi.fn(async (_context: unknown, ms: number) => {
		vi.setSystemTime(Date.now() + ms);
	}),
}));

vi.mock('../GenericFunction', async () => ({
	...(await vi.importActual<typeof _importType1>('../GenericFunction')),
	dropcontactApiRequest: vi.fn(),
}));

const NOT_READY = {
	success: false,
	error: false,
	reason: 'Request not ready yet, try again in 30 seconds',
};

describe('Dropcontact', () => {
	const apiRequest = vi.mocked(dropcontactApiRequest);

	const setupExecuteFunctions = (params: Record<string, unknown>, continueOnFail = false) => {
		const ctx = mockDeep<IExecuteFunctions>();
		ctx.getInputData.mockReturnValue([{ json: {} }]);
		ctx.continueOnFail.mockReturnValue(continueOnFail);
		ctx.getNode.mockReturnValue({
			id: 'dropcontact-node',
			name: 'Dropcontact',
			type: 'n8n-nodes-base.dropcontact',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		});
		ctx.getNodeParameter.mockImplementation(
			(name: string, _itemIndex?: number, fallback?: unknown) =>
				(name in params ? params[name] : fallback) as never,
		);
		ctx.helpers.returnJsonArray.mockImplementation((data) =>
			(Array.isArray(data) ? data : [data]).map((json) => ({ json })),
		);
		ctx.helpers.constructExecutionMetaData.mockImplementation((items, { itemData }) =>
			items.map((item) => ({ ...item, pairedItem: itemData })),
		);
		return ctx;
	};

	const enrichParams = (waitTime: number) => ({
		resource: 'contact',
		operation: 'enrich',
		simplify: false,
		email: 'jan@example.com',
		additionalFields: {},
		options: { waitTime },
		'options.waitTime': waitTime,
	});

	beforeEach(() => {
		vi.useFakeTimers();
		apiRequest.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('enrich', () => {
		it('should fetch the results again until the batch is ready', async () => {
			apiRequest
				.mockResolvedValueOnce({ request_id: 'Hw4Vb8Nc2Ks', success: true, error: false })
				.mockResolvedValueOnce(NOT_READY)
				.mockResolvedValueOnce(NOT_READY)
				.mockResolvedValueOnce({
					success: true,
					error: false,
					data: [{ email: [{ email: 'jan@example.com' }] }],
				});

			const result = await new Dropcontact().execute.call(setupExecuteFunctions(enrichParams(45)));

			expect(apiRequest).toHaveBeenCalledTimes(4);
			expect(apiRequest).toHaveBeenLastCalledWith(
				'GET',
				expect.objectContaining({ value: '/v1/enrich/all/Hw4Vb8Nc2Ks' }),
				{},
				{},
			);
			expect(result).toEqual([
				[{ json: { email: [{ email: 'jan@example.com' }] }, pairedItem: { item: 0 } }],
			]);
		});

		it('should stop when the API returns an error', async () => {
			apiRequest
				.mockResolvedValueOnce({ request_id: 'Hw4Vb8Nc2Ks', success: true, error: false })
				.mockResolvedValueOnce({ success: false, error: true, reason: 'request not found' });

			await expect(
				new Dropcontact().execute.call(setupExecuteFunctions(enrichParams(45))),
			).rejects.toThrow(NodeApiError);
			expect(apiRequest).toHaveBeenCalledTimes(2);
		});

		it('should fail when the batch is not ready after the wait time', async () => {
			apiRequest
				.mockResolvedValueOnce({ request_id: 'Hw4Vb8Nc2Ks', success: true, error: false })
				.mockResolvedValue(NOT_READY);

			await expect(
				new Dropcontact().execute.call(setupExecuteFunctions(enrichParams(20))),
			).rejects.toThrow(NodeApiError);
			expect(apiRequest).toHaveBeenCalledTimes(3);
		});

		it('should not fetch the results when the request fails', async () => {
			apiRequest.mockResolvedValueOnce({ success: false, error: true, reason: 'no credits' });

			const result = await new Dropcontact().execute.call(
				setupExecuteFunctions(enrichParams(45), true),
			);

			expect(apiRequest).toHaveBeenCalledTimes(1);
			expect(result).toEqual([[{ json: { error: 'no credits' }, pairedItem: [{ item: 0 }] }]]);
		});

		it('should send the resume URL and wait for the callback when Use Callback is on', async () => {
			vi.setSystemTime(new Date('2026-12-11T10:00:00Z'));
			apiRequest.mockResolvedValueOnce({ request_id: 'Hw4Vb8Nc2Ks', success: true, error: false });
			const ctx = setupExecuteFunctions({ ...enrichParams(300), useCallback: true });
			ctx.getWorkflowDataProxy.mockReturnValue({
				$execution: { resumeUrl: 'https://acme.app.n8n.cloud/webhook-waiting/42?signature=abc' },
			} as never);

			const result = await new Dropcontact().execute.call(ctx);

			expect(apiRequest).toHaveBeenCalledTimes(1);
			expect(apiRequest).toHaveBeenCalledWith(
				'POST',
				expect.objectContaining({ value: '/v1/enrich/all' }),
				expect.objectContaining({
					custom_callback_url: 'https://acme.app.n8n.cloud/webhook-waiting/42?signature=abc',
				}),
				{},
			);
			expect(ctx.putExecutionToWait).toHaveBeenCalledWith(new Date('2026-12-11T11:00:00Z'));
			expect(result).toEqual([
				[{ json: { request_id: 'Hw4Vb8Nc2Ks' }, pairedItem: [{ item: 0 }] }],
			]);
		});
	});

	describe('webhook', () => {
		it('should return one item for each contact of the callback', async () => {
			const ctx = mockDeep<IWebhookFunctions>();
			ctx.getRequestObject.mockReturnValue({
				body: [
					{
						id: 'b1c2',
						version: 1,
						event_type: 'enrich_api_result',
						occurred_at: 1797000000,
						data: {
							request_id: 'Hw4Vb8Nc2Ks',
							data: [{ email: [{ email: 'jan@example.com' }] }, { first_name: 'Ana' }],
						},
					},
				],
			} as never);
			ctx.helpers.returnJsonArray.mockImplementation((data) =>
				(Array.isArray(data) ? data : [data]).map((json) => ({ json })),
			);

			const result = await new Dropcontact().webhook.call(ctx);

			expect(result).toEqual({
				workflowData: [
					[{ json: { email: [{ email: 'jan@example.com' }] } }, { json: { first_name: 'Ana' } }],
				],
			});
		});
	});
});
