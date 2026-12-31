import type { ILoadOptionsFunctions } from 'n8n-workflow';
import { mockDeep } from 'vitest-mock-extended';

import { getTeamProjects } from '../../shared/Projects';

describe('getTeamProjects', () => {
	it('should list the team projects of all pages, sorted by name, without personal projects', async () => {
		const context = mockDeep<ILoadOptionsFunctions>();
		context.getCredentials.mockResolvedValue({
			apiKey: 'test-api-key',
			baseUrl: 'http://localhost:5678/api/v1',
		});
		context.helpers.httpRequestWithAuthentication
			.mockResolvedValueOnce({
				data: [
					{ id: 'project1', name: 'Support', type: 'team' },
					{ id: 'project2', name: 'Ada Lovelace <ada@example.com>', type: 'personal' },
				],
				nextCursor: 'page2',
			})
			.mockResolvedValueOnce({
				data: [{ id: 'project3', name: 'Billing', type: 'team' }],
				nextCursor: null,
			});

		const result = await getTeamProjects.call(context);

		expect(result).toEqual([
			{ name: 'Billing', value: 'project3' },
			{ name: 'Support', value: 'project1' },
		]);
	});
});
