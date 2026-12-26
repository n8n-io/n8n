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
	it('formats v2 profiles using fullName, businessName, and firstName/lastName with id suffix', () => {
		const options = formatProfileOptions([
			{ id: 1, type: 'PERSONAL', fullName: 'Jane Doe' },
			{ id: 2, type: 'BUSINESS', businessName: 'Active NZ Ltd' },
			{ id: 3, type: 'BUSINESS', fullName: 'Second Venture Ltd', businessName: 'Ignored Name' },
			{ id: 4, type: 'PERSONAL', firstName: 'John', lastName: 'Smith' },
		]);

		expect(options).toEqual([
			{ name: 'Personal - Jane Doe (1)', value: 1 },
			{ name: 'Business - Active NZ Ltd (2)', value: 2 },
			{ name: 'Business - Second Venture Ltd (3)', value: 3 },
			{ name: 'Personal - John Smith (4)', value: 4 },
		]);
	});

	it('sorts deactivated and hidden profiles after active ones with marker suffixes', () => {
		const options = formatProfileOptions([
			{ id: 2, type: 'BUSINESS', fullName: 'Closed Co', currentState: 'DEACTIVATED' },
			{ id: 1, type: 'BUSINESS', fullName: 'Active Co', currentState: 'VISIBLE' },
			{ id: 3, type: 'PERSONAL', fullName: 'Hidden Person', currentState: 'hidden' },
			{ id: 4, type: 'BUSINESS', fullName: 'No State Co' },
		]);

		expect(options).toEqual([
			{ name: 'Business - Active Co (1)', value: 1 },
			{ name: 'Business - No State Co (4)', value: 4 },
			{ name: 'Business - Closed Co (2) [Deactivated]', value: 2 },
			{ name: 'Personal - Hidden Person (3) [Hidden]', value: 3 },
		]);
	});

	it('falls back to capitalized profile type with id suffix to prevent collisions', () => {
		const options = formatProfileOptions([
			{ id: 10, type: 'PERSONAL' },
			{ id: 20, type: 'BUSINESS', fullName: '   ' },
			{ id: 30, type: 'BUSINESS' },
		]);

		expect(options).toEqual([
			{ name: 'Personal (10)', value: 10 },
			{ name: 'Business (20)', value: 20 },
			{ name: 'Business (30)', value: 30 },
		]);
	});
});
