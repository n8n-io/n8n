import type { IExecuteFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { formatProfileOptions, wiseApiRequest } from '../GenericFunctions';

describe('wiseApiRequest', () => {
	it.each([
		['test', 'https://api.wise-sandbox.com/v2/profiles'],
		['live', 'https://api.wise.com/v2/profiles'],
	] as const)('uses the %s API URL', async (environment, url) => {
		const executeFunctions = mockDeep<IExecuteFunctions>();
		executeFunctions.getCredentials.mockResolvedValue({
			apiToken: 'token',
			environment,
		});
		executeFunctions.helpers.httpRequest.mockResolvedValue({
			statusCode: 200,
			body: {},
		});

		await wiseApiRequest.call(executeFunctions, 'GET', requestPath`v2/profiles`);

		expect(String(executeFunctions.helpers.httpRequest.mock.calls[0][0].url)).toBe(url);
	});

	it('should encode a path value that contains a slash', async () => {
		const executeFunctions = mockDeep<IExecuteFunctions>();
		executeFunctions.getCredentials.mockResolvedValue({ apiToken: 'token', environment: 'live' });
		executeFunctions.helpers.httpRequest.mockResolvedValue({ statusCode: 200, body: {} });

		const profileId = '1001/transfers?x=1';
		await wiseApiRequest.call(executeFunctions, 'GET', requestPath`v2/profiles/${profileId}`);

		expect(String(executeFunctions.helpers.httpRequest.mock.calls[0][0].url)).toBe(
			'https://api.wise.com/v2/profiles/1001%2Ftransfers%3Fx=1',
		);
	});
});

describe('formatProfileOptions', () => {
	it('handles v2 uppercase and v1 lowercase profile types and includes names', () => {
		const options = formatProfileOptions([
			{ id: 1, type: 'PERSONAL', fullName: 'Jane Doe' },
			{ id: 2, type: 'BUSINESS', details: { name: 'Active NZ Ltd' } },
			{ id: 3, type: 'business', details: { name: 'Second Venture Ltd' } },
			{ id: 4, type: 'personal', details: { firstName: 'John', lastName: 'Smith' } },
		]);

		expect(options).toEqual([
			{ name: 'Personal - Jane Doe', value: 1 },
			{ name: 'Business - Active NZ Ltd', value: 2 },
			{ name: 'Business - Second Venture Ltd', value: 3 },
			{ name: 'Personal - John Smith', value: 4 },
		]);
	});

	it('excludes deactivated and hidden profiles', () => {
		const options = formatProfileOptions([
			{ id: 1, type: 'BUSINESS', fullName: 'Active Co', currentState: 'VISIBLE' },
			{ id: 2, type: 'BUSINESS', fullName: 'Closed Co', currentState: 'DEACTIVATED' },
			{ id: 3, type: 'PERSONAL', fullName: 'Hidden Person', currentState: 'hidden' },
			{ id: 4, type: 'BUSINESS', fullName: 'No State Co' },
		]);

		expect(options).toEqual([
			{ name: 'Business - Active Co', value: 1 },
			{ name: 'Business - No State Co', value: 4 },
		]);
	});

	it('falls back to capitalized profile type when no name fields are present', () => {
		const options = formatProfileOptions([
			{ id: 10, type: 'PERSONAL' },
			{ id: 20, type: 'business', fullName: '   ' },
		]);

		expect(options).toEqual([
			{ name: 'Personal', value: 10 },
			{ name: 'Business', value: 20 },
		]);
	});
});
