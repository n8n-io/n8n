import type { IExecuteFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { nasaApiRequest } from '../GenericFunctions';

describe('nasaApiRequest', () => {
	it('should encode path values', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getCredentials.mockResolvedValue({ api_key: 'fake-api-key' });
		context.helpers.request.mockResolvedValue({});

		const asteroidId = '3542519/browse';
		await nasaApiRequest.call(context, 'GET', requestPath`/neo/rest/v1/neo/${asteroidId}`, {});

		expect(context.helpers.request).toHaveBeenCalledWith(
			expect.objectContaining({
				uri: expect.objectContaining({
					value: 'https://api.nasa.gov/neo/rest/v1/neo/3542519%2Fbrowse',
				}),
			}),
		);
	});

	it('routes DONKI requests to the current CCMC API', async () => {
		const executeFunctions = mockDeep<IExecuteFunctions>();
		executeFunctions.getCredentials.mockResolvedValue({ api_key: 'test-key' });
		executeFunctions.helpers.request.mockResolvedValue([]);

		await nasaApiRequest.call(executeFunctions, 'GET', requestPath`/DONKI/FLR`, {
			startDate: '2026-10-01',
			endDate: '2026-10-02',
		});

		expect(executeFunctions.helpers.request).toHaveBeenCalledWith({
			method: 'GET',
			qs: {
				api_key: 'test-key',
				startDate: '2026-10-01',
				endDate: '2026-10-02',
			},
			uri: expect.objectContaining({
				value: 'https://ccmc.gsfc.nasa.gov/DONKI-API/get/FLR',
			}),
			json: true,
		});
	});

	it('keeps non-DONKI requests on the NASA API', async () => {
		const executeFunctions = mockDeep<IExecuteFunctions>();
		executeFunctions.getCredentials.mockResolvedValue({ api_key: 'test-key' });
		executeFunctions.helpers.request.mockResolvedValue({});

		await nasaApiRequest.call(executeFunctions, 'GET', requestPath`/planetary/apod`, {});

		expect(executeFunctions.helpers.request).toHaveBeenCalledWith(
			expect.objectContaining({
				uri: expect.objectContaining({ value: 'https://api.nasa.gov/planetary/apod' }),
				qs: { api_key: 'test-key' },
			}),
		);
	});
});
