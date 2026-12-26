import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { Wise } from '../Wise.node';

describe('Wise', () => {
	const requestedUrl = (httpRequest: { mock: { calls: Array<Array<{ url: unknown }>> } }) =>
		String(httpRequest.mock.calls[0][0].url);

	it('calls GET v2/profiles/{profileId} for profile:get', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		context.getNodeParameter.mockImplementation((name: string) => {
			if (name === 'resource') return 'profile';
			if (name === 'operation') return 'get';
			if (name === 'profileId') return 12345;
			return undefined;
		});
		context.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body: { id: 12345, type: 'BUSINESS', fullName: 'Active NZ Ltd' },
		});
		context.helpers.constructExecutionMetaData.mockImplementation((data, { itemData }) =>
			data.map((item) => ({ ...item, pairedItem: itemData })),
		);
		context.helpers.returnJsonArray.mockImplementation((data) =>
			Array.isArray(data) ? data.map((json) => ({ json })) : [{ json: data }],
		);

		await new Wise().execute.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v2/profiles/12345');
	});

	it('calls GET v2/profiles for profile:getAll', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		context.getNodeParameter.mockImplementation((name: string) => {
			if (name === 'resource') return 'profile';
			if (name === 'operation') return 'getAll';
			return undefined;
		});
		context.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body: [{ id: 12345, type: 'BUSINESS', fullName: 'Active NZ Ltd' }],
		});
		context.helpers.constructExecutionMetaData.mockImplementation((data, { itemData }) =>
			data.map((item) => ({ ...item, pairedItem: itemData })),
		);
		context.helpers.returnJsonArray.mockImplementation((data) =>
			Array.isArray(data) ? data.map((json) => ({ json })) : [{ json: data }],
		);

		await new Wise().execute.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v2/profiles');
	});

	it('loads active v2 profiles with names and excludes deactivated profiles', async () => {
		const context = mockDeep<ILoadOptionsFunctions>();
		context.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		context.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body: [
				{ id: 1, type: 'PERSONAL', fullName: 'Jane Doe', currentState: 'VISIBLE' },
				{ id: 2, type: 'BUSINESS', details: { name: 'Old Co' }, currentState: 'DEACTIVATED' },
				{ id: 3, type: 'BUSINESS', details: { name: 'Active NZ Ltd' }, currentState: 'VISIBLE' },
			],
		});

		const options = await new Wise().methods.loadOptions.getProfiles.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v2/profiles');
		expect(options).toEqual([
			{ name: 'Personal - Jane Doe', value: 1 },
			{ name: 'Business - Active NZ Ltd', value: 3 },
		]);
	});
});
