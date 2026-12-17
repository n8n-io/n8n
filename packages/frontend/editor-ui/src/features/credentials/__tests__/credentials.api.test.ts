import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest, ResponseError } from '@n8n/rest-api-client';

import { getUsableCredentials } from '../credentials.api';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	makeRestApiRequest: vi.fn(),
}));

const context = { baseUrl: 'http://localhost/rest' } as IRestApiContext;
const request = vi.mocked(makeRestApiRequest);
const agentScope = { projectId: 'p1', forAgent: true, agentId: 'a1' };

describe('getUsableCredentials', () => {
	beforeEach(() => {
		request.mockReset();
	});

	it('loads the credentials of an agent from the agent endpoint', async () => {
		request.mockResolvedValue([{ id: 'c-gh' }]);

		expect(await getUsableCredentials(context, agentScope)).toEqual([{ id: 'c-gh' }]);
		expect(request).toHaveBeenCalledTimes(1);
		expect(request).toHaveBeenCalledWith(context, 'GET', '/projects/p1/agents/v2/a1/credentials');
	});

	it('falls back to the project credentials for an agent that is not saved yet', async () => {
		request
			.mockRejectedValueOnce(new ResponseError('Not found', { httpStatusCode: 404 }))
			.mockResolvedValueOnce([{ id: 'c-slack' }]);

		expect(await getUsableCredentials(context, agentScope)).toEqual([{ id: 'c-slack' }]);
		expect(request).toHaveBeenLastCalledWith(context, 'GET', '/credentials/for-workflow', {
			projectId: 'p1',
			forAgent: true,
		});
	});

	it('does not hide other errors of the agent endpoint', async () => {
		request.mockRejectedValueOnce(new ResponseError('Forbidden', { httpStatusCode: 403 }));

		await expect(getUsableCredentials(context, agentScope)).rejects.toThrow('Forbidden');
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('keeps the project endpoint for a scope without an agent', async () => {
		request.mockResolvedValue([]);

		await getUsableCredentials(context, { projectId: 'p1', forAgent: true });

		expect(request).toHaveBeenCalledWith(context, 'GET', '/credentials/for-workflow', {
			projectId: 'p1',
			forAgent: true,
		});
	});
});
