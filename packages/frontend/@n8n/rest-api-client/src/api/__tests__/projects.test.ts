import type { IRestApiContext } from '../../types';
import * as utils from '../../utils';
import { searchProjects } from '../projects';

vi.mock('../../utils');

const context = {} as IRestApiContext;

describe('searchProjects', () => {
	it('sends the filters of a project search to GET /projects', async () => {
		vi.mocked(utils.getFullApiResponse).mockResolvedValueOnce({ count: 0, data: [] });
		const filters = { search: 'ord', take: 10, skip: 5, type: 'team', activated: true } as const;

		await searchProjects(context, filters);

		expect(utils.getFullApiResponse).toHaveBeenCalledExactlyOnceWith(
			context,
			'GET',
			'/projects',
			filters,
		);
	});
});
