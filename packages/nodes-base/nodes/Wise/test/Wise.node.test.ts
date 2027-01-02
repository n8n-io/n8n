import type { IExecuteFunctions, ILoadOptionsFunctions, INode } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { Wise } from '../Wise.node';

describe('Wise', () => {
	const requestedUrl = (httpRequest: { mock: { calls: Array<Array<{ url: unknown }>> } }) =>
		String(httpRequest.mock.calls[0][0].url);

	const createExecuteContext = (typeVersion: number, operation: 'get' | 'getAll', body: unknown) => {
		const context = mockDeep<IExecuteFunctions>();
		context.getNode.mockReturnValue({ typeVersion } as INode);
		context.getInputData.mockReturnValue([{ json: {} }]);
		context.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		context.getNodeParameter.mockImplementation((name: string) => {
			if (name === 'resource') return 'profile';
			if (name === 'operation') return operation;
			if (name === 'profileId') return 12345;
			return undefined;
		});
		context.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body,
		});
		context.helpers.constructExecutionMetaData.mockImplementation((data, { itemData }) =>
			data.map((item) => ({ ...item, pairedItem: itemData })),
		);
		context.helpers.returnJsonArray.mockImplementation((data) =>
			Array.isArray(data) ? data.map((json) => ({ json })) : [{ json: data }],
		);
		return context;
	};

	it('calls GET v1/profiles/{profileId} for profile:get on typeVersion 1', async () => {
		const context = createExecuteContext(1, 'get', { id: 12345, type: 'business' });

		await new Wise().execute.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v1/profiles/12345');
	});

	it('calls GET v1/profiles for profile:getAll on typeVersion 1', async () => {
		const context = createExecuteContext(1, 'getAll', [{ id: 12345, type: 'business' }]);

		await new Wise().execute.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v1/profiles');
	});

	it('calls GET v2/profiles/{profileId} for profile:get on typeVersion 1.1', async () => {
		const payload = {
			id: 12345,
			type: 'BUSINESS',
			fullName: 'Active NZ Ltd',
			currentState: 'VISIBLE',
		};
		const context = createExecuteContext(1.1, 'get', payload);

		const result = await new Wise().execute.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v2/profiles/12345');
		expect(result).toEqual([[{ json: payload }]]);
	});

	it('calls GET v2/profiles for profile:getAll on typeVersion 1.1', async () => {
		const payload = [
			{
				id: 12345,
				type: 'BUSINESS',
				fullName: 'Active NZ Ltd',
				currentState: 'VISIBLE',
			},
		];
		const context = createExecuteContext(1.1, 'getAll', payload);

		const result = await new Wise().execute.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v2/profiles');
		expect(result).toEqual([[{ json: payload[0] }]]);
	});

	it('loads v2 profiles with id suffixes and sorts deactivated profiles last', async () => {
		const context = mockDeep<ILoadOptionsFunctions>();
		context.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		context.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body: [
				{ id: 1, type: 'PERSONAL', fullName: 'Jane Doe', currentState: 'VISIBLE' },
				{ id: 2, type: 'BUSINESS', businessName: 'Old Co', currentState: 'DEACTIVATED' },
				{ id: 3, type: 'BUSINESS', businessName: 'Active NZ Ltd', currentState: 'VISIBLE' },
			],
		});

		const options = await new Wise().methods.loadOptions.getProfiles.call(context);

		expect(requestedUrl(context.helpers.httpRequest)).toBe('https://api.wise.com/v2/profiles');
		expect(options).toEqual([
			{ name: 'Personal - Jane Doe (1)', value: 1 },
			{ name: 'Business - Active NZ Ltd (3)', value: 3 },
			{ name: 'Business - Old Co (2) [Deactivated]', value: 2 },
		]);
	});
});
